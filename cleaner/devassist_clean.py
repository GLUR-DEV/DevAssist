#!/usr/bin/env python3
"""DevAssist: clean hidden characters and image metadata from files that are new to a git repository.

Usage (run inside the repository):
  devassist_clean.py hook      pre-commit: clean the new files in this commit and re-stage them
  devassist_clean.py inspect   list what would be removed from new staged and untracked files (JSON)
  devassist_clean.py clean     clean new staged and untracked files (JSON)
  devassist_clean.py pictures  clean the pictures on stdin, {name: base64}, and print them (JSON). Works anywhere

"New" means not in the last commit. Everything is read and cleaned in memory first, so an error leaves every
file as it was. Exit code 0 = done, 1 = failed (the hook then stops the commit).
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import unicodedata
import zlib
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))

import text_unicode  # noqa: E402
from common import looks_binary  # noqa: E402

MAX_TEXT = 5 * 1024 * 1024
MAX_IMAGE = 50 * 1024 * 1024
KEEP_BACKUPS = 10
IGNORE_FILE = ".devassistignore"
IMAGE_EXTS = {
    ".png", ".apng", ".jpg", ".jpeg", ".jfif", ".webp", ".gif", ".svg",
    ".bmp", ".dib", ".tif", ".tiff", ".avif", ".heic", ".heif",
}
LOCKFILES = {
    "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb",
    "composer.lock", "gemfile.lock", "poetry.lock", "pipfile.lock", "uv.lock", "cargo.lock", "go.sum",
    "packages.lock.json", "flake.lock",
}  # fmt: skip
LFS_POINTER = b"version https://git-lfs.github.com/spec/"
NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


class CleanError(Exception):
    """A problem to show to the user as it is."""


# ---------------------------------------------------------------------------
# Text
# ---------------------------------------------------------------------------

# Windows PowerShell 5.1 and Excel need a byte order mark to read these as UTF-8.
BOM_EXTS = {".ps1", ".psm1", ".psd1", ".csv"}
MARKDOWN_EXTS = {".md", ".markdown", ".mdx"}
HTML_EXTS = {".html", ".htm"}

# Keys that exist only to mark where content came from, compared without case, "-", "_", ":" and ".".
# Working keys such as "model" and "description" are deliberately absent.
AI_MARKER_KEYS = {
    "aigenerated", "generatedbyai", "aigc", "c2pa", "contentcredentials", "synthid", "digitalsourcetype",
}  # fmt: skip

# ChatGPT citations, e.g. U+E200 "cite" U+E202 "turn0search1" U+E201. Other private-use characters are often icons.
CITATION_RE = re.compile("\ue200(?:file)?cite\ue202[^\ue200\ue201\r\n]{1,400}\ue201")
CITATION_SPAN_RE = re.compile("[\ue203\ue204]")  # marks the cited words; removed only next to real citations


def _is_marker_key(key: str) -> bool:
    return re.sub(r"[-_:.\s]", "", key).lower() in AI_MARKER_KEYS


def clean_characters(text: str, ext: str) -> tuple[str, Counter]:
    """Remove invisible characters, keeping the ones that emoji, scripts and icon fonts rely on."""
    found: Counter = Counter()
    if text.isascii():
        return text, found

    bom = "\ufeff" if ext in BOM_EXTS and text.startswith("\ufeff") else ""
    text = text[len(bom) :]

    text, n = CITATION_RE.subn("", text)
    if n:
        found["ChatGPT citation marker"] += n
        text = CITATION_SPAN_RE.sub("", text)

    unusual = set(text)
    suspects = [
        c
        for c in unusual
        if ord(c) > 0x7F
        and not text_unicode._is_private_use(ord(c))
        and (
            text_unicode._is_strip_cp(ord(c))
            or ord(c) in text_unicode.SPACE_HOMOGLYPHS
            or unicodedata.category(c) == "Cf"
        )
    ]
    if not suspects:
        return bom + text, found

    # Direction marks are normal in Arabic or Hebrew text; elsewhere they can only hide or reorder things.
    has_rtl = any(unicodedata.bidirectional(c) in ("R", "AL") for c in unusual)
    has_cjk = any(text_unicode._is_cjk_ideograph(ord(c)) or 0x3040 <= ord(c) <= 0x30FF for c in unusual)
    flags = text_unicode._valid_flag_tag_indices(text)
    embeddings = text_unicode._valid_bidi_embedding_indices(text) if has_rtl else set()

    out: list[str] = []
    last = 0
    replaced: dict[int, str] = {}
    removed: set[int] = set()
    for m in re.finditer("[" + re.escape("".join(suspects)) + "]", text):
        i, ch = m.start(), m.group()
        if ch == "\u3000" and has_cjk:
            continue  # the normal full-width space of Chinese and Japanese text
        # The nearest earlier character that was kept and is not itself joining glue.
        j = i - 1
        while j >= 0 and (j in removed or (j not in replaced and text_unicode._is_glue(ord(text[j])))):
            j -= 1
        action, new, _kind = text_unicode._decide(
            ch,
            replaced.get(j, text[j]) if j >= 0 else None,
            text[i - 1] if i else None,
            text[i + 1] if i + 1 < len(text) else None,
            valid_flag_tag=i in flags,
            valid_bidi_embedding=i in embeddings,
            normalize_spaces=True,
            treat_confusables=False,
            strip_emoji_glue=False,
            strip_bidi=not has_rtl,
        )
        if action == "keep":
            continue
        out.append(text[last:i])
        out.append(new)
        last = i + 1
        if action == "replace":
            replaced[i] = new
        else:
            removed.add(i)
        found[f"{unicodedata.name(ch, 'unnamed character').lower()} (U+{ord(ch):04X})"] += 1
    out.append(text[last:])
    return bom + "".join(out), found


def clean_front_matter(text: str) -> tuple[str, Counter]:
    found: Counter = Counter()
    m = re.match(r"(\ufeff?---[ \t]*\r?\n)(.*?)(^---[ \t]*(?:\r?\n|\Z))", text, re.S | re.M)
    if not m:
        return text, found
    kept: list[str] = []
    dropping = False
    for line in m.group(2).splitlines(keepends=True):
        key = re.match(r"([A-Za-z0-9_.:-]+?)\s*:(?:\s|$)", line)
        if key:
            dropping = _is_marker_key(key.group(1))
            if dropping:
                found[f"front matter {key.group(1)}"] += 1
        elif line.strip() and line[0] not in " \t-":
            dropping = False
        if not dropping:
            kept.append(line)
    if not found:
        return text, found
    body = text[m.end() :]
    if "".join(kept).strip():
        return m.group(1) + "".join(kept) + m.group(3) + body, found
    return body.lstrip("\r\n"), found


def clean_html_meta(text: str) -> tuple[str, Counter]:
    found: Counter = Counter()

    def sub(m: re.Match) -> str:
        name = re.search(r"""\s(?:name|property)\s*=\s*["']?([^"'\s>]+)""", m.group(), re.I)
        if not name or not _is_marker_key(name.group(1)):
            return m.group()
        found[f"meta tag {name.group(1)}"] += 1
        return ""

    return re.sub(r"<meta\b[^>]*>", sub, text, flags=re.I), found


def clean_text(text: str, ext: str) -> tuple[str, Counter]:
    text, found = clean_characters(text, ext)
    if ext in MARKDOWN_EXTS:
        text, more = clean_front_matter(text)
        found += more
    elif ext in HTML_EXTS:
        text, more = clean_html_meta(text)
        found += more
    return text, found


# ---------------------------------------------------------------------------
# Images: pixels, animation, rotation and colour data stay; everything else goes
# ---------------------------------------------------------------------------

def _orientation_tiff(value: int) -> bytes:
    """An EXIF block holding only the rotation, to put back in place of the full one."""
    return b"II*\x00\x08\x00\x00\x00" + struct.pack("<HHHIHHI", 1, 0x0112, 3, 1, value, 0, 0)


def _orientation(tiff: bytes) -> int:
    """Rotation (2-8) stored in an EXIF TIFF block, or 0 when there is none or it is the default."""
    try:
        bo = {b"II": "<", b"MM": ">"}[tiff[:2]]
        ifd = struct.unpack(bo + "I", tiff[4:8])[0]
        for k in range(struct.unpack(bo + "H", tiff[ifd : ifd + 2])[0]):
            entry = tiff[ifd + 2 + 12 * k : ifd + 14 + 12 * k]
            if struct.unpack(bo + "H", entry[:2])[0] == 0x0112:
                value = struct.unpack(bo + "H", entry[8:10])[0]
                return value if 2 <= value <= 8 else 0
    except (KeyError, struct.error):
        pass
    return 0


PNG_KEEP = {
    b"tRNS", b"gAMA", b"cHRM", b"sRGB", b"iCCP", b"sBIT", b"bKGD", b"pHYs", b"hIST", b"sPLT",
    b"cICP", b"mDCV", b"mDCv", b"cLLI", b"cLLi", b"acTL", b"fcTL", b"fdAT", b"npTc", b"npOl", b"npLb",
}  # fmt: skip


def strip_png(data: bytes, **_: object) -> tuple[bytes, list[str]]:
    out = bytearray(data[:8])
    actions: list[str] = []
    pos = 8
    while True:
        if pos + 12 > len(data):
            raise CleanError("the PNG file is damaged or cut short")
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        end = pos + 12 + length
        if end > len(data):
            raise CleanError("the PNG file is damaged or cut short")
        chunk = data[pos:end]
        if ctype == b"eXIf":
            rotation = _orientation(chunk[8:-4])
            if rotation:
                body = ctype + _orientation_tiff(rotation)
                new = struct.pack(">I", len(body) - 4) + body + struct.pack(">I", zlib.crc32(body))
                out += new
            if not rotation or new != chunk:
                actions.append("drop PNG eXIf")
        elif not ctype[0] & 0x20 or ctype in PNG_KEEP:  # upper-case first letter = needed to show the image
            out += chunk
        else:
            actions.append(f"drop PNG {ctype.decode('latin-1')}")
        pos = end
        if ctype == b"IEND":
            break
    if pos < len(data):
        actions.append("drop PNG trailing data")
    return bytes(out), actions


def strip_jpeg(data: bytes, **_: object) -> tuple[bytes, list[str]]:
    out = bytearray(b"\xff\xd8")
    actions: list[str] = []
    pos, n = 2, len(data)
    damaged = CleanError("the JPEG file is damaged or cut short")
    while True:
        if pos + 2 > n or data[pos] != 0xFF:
            raise damaged
        while pos + 1 < n and data[pos + 1] == 0xFF:  # fill bytes
            pos += 1
        if pos + 2 > n:
            raise damaged
        marker = data[pos + 1]
        if marker == 0xD9:
            out += b"\xff\xd9"
            pos += 2
            break
        if marker == 0x01 or 0xD0 <= marker <= 0xD7:
            out += data[pos : pos + 2]
            pos += 2
            continue
        if pos + 4 > n:
            raise damaged
        end = pos + 2 + struct.unpack(">H", data[pos + 2 : pos + 4])[0]
        if end > n or end < pos + 4:
            raise damaged
        segment, body = data[pos:end], data[pos + 4 : end]
        name = "comment" if marker == 0xFE else f"APP{marker - 0xE0}"
        if marker == 0xE1 and body.startswith(b"Exif\x00"):
            rotation = _orientation(body[6:])
            new = b""
            if rotation:
                payload = b"Exif\x00\x00" + _orientation_tiff(rotation)
                new = b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload
                out += new
            if new != segment:
                actions.append("drop JPEG EXIF")
        elif marker == 0xFE or (
            0xE0 <= marker <= 0xEF
            and not (marker == 0xE0 and body.startswith(b"JFIF\x00"))
            and not (marker == 0xE2 and body.startswith(b"ICC_PROFILE\x00"))
            and not (marker == 0xEE and body.startswith(b"Adobe"))  # tells decoders how colours are stored
        ):
            actions.append(f"drop JPEG {name}")
        else:
            out += segment
        pos = end
        if marker == 0xDA:  # compressed pixels follow, up to the next real marker
            m = re.compile(rb"\xff+[^\x00\xd0-\xd7\xff]").search(data, pos)
            if not m:
                raise damaged
            out += data[pos : m.start()]
            pos = m.start()
    if pos < n:
        actions.append("drop JPEG trailing data")
    return bytes(out), actions


def strip_webp(data: bytes, **_: object) -> tuple[bytes, list[str]]:
    size = struct.unpack("<I", data[4:8])[0] + 8
    damaged = CleanError("the WebP file is damaged or cut short")
    if size > len(data):
        raise damaged
    actions = ["drop WebP trailing data"] if size < len(data) else []
    kept: list[tuple[bytes, bytes]] = []
    pos = 12
    while pos + 8 <= size:
        fourcc = data[pos : pos + 4]
        length = struct.unpack("<I", data[pos + 4 : pos + 8])[0]
        payload = data[pos + 8 : pos + 8 + length]
        pos += 8 + length
        if pos > size:
            raise damaged
        pos += length & 1
        if fourcc == b"EXIF":
            tiff = payload[6:] if payload.startswith(b"Exif\x00\x00") else payload
            rotation = _orientation(tiff)
            new = _orientation_tiff(rotation) if rotation else b""
            if new:
                kept.append((fourcc, new))
            if new != payload:
                actions.append("drop WebP EXIF")
        elif fourcc in (b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP"):
            kept.append((fourcc, payload))
        else:
            actions.append(f"drop WebP {fourcc.decode('latin-1').strip()}")
    names = {f for f, _ in kept}
    if not names & {b"VP8 ", b"VP8L", b"ANMF"}:
        raise damaged
    body = bytearray(b"WEBP")
    for fourcc, payload in kept:
        if fourcc == b"VP8X":  # flags say which metadata follows: 0x08 = EXIF, 0x04 = XMP
            payload = bytes([payload[0] & ~0x0C | (0x08 if b"EXIF" in names else 0)]) + payload[1:]
        body += fourcc + struct.pack("<I", len(payload)) + payload + b"\x00" * (len(payload) & 1)
    return b"RIFF" + struct.pack("<I", len(body)) + bytes(body), actions


def _blank_heif_items(data: bytes) -> tuple[bytes, list[str]]:
    """Overwrite the EXIF and XMP items of a HEIC/AVIF file in place, so no offset changes.

    Rotation is a separate image property in these formats and is not affected.
    """
    import image_meta

    top, _ = image_meta._parse_isobmff_boxes(data)
    pos = 0
    out = bytearray(data)
    actions: list[str] = []
    for fourcc, payload, size, header in top:
        if fourcc == b"meta":
            base = pos + header
            boxes, _ = image_meta._parse_isobmff_boxes(payload, start=4)
            sub = {}
            at = base + 4
            for f, p, s, h in boxes:
                sub[f] = (p, at + h)
                at += s
            if b"iinf" in sub and b"iloc" in sub:
                kinds = _heif_metadata_items(sub[b"iinf"][0])
                idat = sub.get(b"idat", (b"", 0))[1]
                for item, spans in _heif_locations(sub[b"iloc"][0], idat).items():
                    if item not in kinds:
                        continue
                    total = 0
                    for start, length in spans:
                        length = length or len(data) - start
                        if start < 0 or start + length > len(data):
                            raise CleanError("the image's metadata points outside the file")
                        total += length
                    if kinds[item] == "EXIF" and total >= 18:
                        blank = b"\0\0\0\0II*\0\x08\0\0\0".ljust(total, b"\0")  # valid, with no entries
                    else:
                        blank = (b" " if kinds[item] == "XMP" else b"\0") * total
                    used = 0
                    before = bytes(out)
                    for start, length in spans:
                        length = length or len(data) - start
                        out[start : start + length] = blank[used : used + length]
                        used += length
                    if out != before:
                        actions.append(f"drop {kinds[item]}")
        pos += size
    return bytes(out), actions


def _heif_metadata_items(iinf: bytes) -> dict[int, str]:
    import image_meta

    items: dict[int, str] = {}
    entries, _ = image_meta._parse_isobmff_boxes(iinf, start=6 if iinf[0] == 0 else 8)
    for fourcc, p, _size, _header in entries:
        if fourcc != b"infe" or p[0] < 2:
            continue
        wide = p[0] >= 3
        item = struct.unpack(">I" if wide else ">H", p[4 : 8 if wide else 6])[0]
        at = 10 if wide else 8
        kind = p[at : at + 4]
        if kind == b"Exif":
            items[item] = "EXIF"
        elif kind == b"mime" and b"rdf+xml" in p[at + 4 :]:
            items[item] = "XMP"
    return items


def _heif_locations(p: bytes, idat: int) -> dict[int, list[tuple[int, int]]]:
    """Item id -> [(file offset, length)] from an iloc box. Length 0 means "to the end of the file"."""
    version = p[0]
    sizes = p[4] >> 4, p[4] & 15, p[5] >> 4, p[5] & 15 if version in (1, 2) else 0
    offset_size, length_size, base_size, index_size = sizes
    pos = 6

    def read(size: int) -> int:
        nonlocal pos
        if pos + size > len(p):
            raise CleanError("the image's metadata index is damaged")
        pos += size
        return int.from_bytes(p[pos - size : pos], "big")

    locations: dict[int, list[tuple[int, int]]] = {}
    for _ in range(read(4 if version == 2 else 2)):
        item = read(4 if version == 2 else 2)
        method = read(2) & 15 if version in (1, 2) else 0
        read(2)  # data reference
        base = read(base_size)
        spans = []
        for _ in range(read(2)):
            read(index_size)
            offset = read(offset_size)
            spans.append((base + offset + (idat if method == 1 else 0), read(length_size)))
        if method in (0, 1):
            locations[item] = spans
    return locations


def _strip_vendored(fmt: str, data: bytes) -> tuple[bytes, list[str]]:
    import image_meta

    if fmt in ("avif", "heic"):
        data, actions = _blank_heif_items(data)
        out, more = image_meta.strip_isobmff(data, fmt)
        return out, actions + more
    # A second way of writing the loop count; without it an animation would play once.
    image_meta._GIF_CONTROL_APPLICATION_IDS = (b"NETSCAPE2.0", b"ANIMEXTS1.0", b"ICCRGBG1012")
    return {"gif": image_meta.strip_gif, "bmp": image_meta.strip_bmp, "tiff": image_meta.strip_tiff}[fmt](data)


def image_format(data: bytes, ext: str) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:2] == b"BM" and ext in (".bmp", ".dib"):
        return "bmp"
    # Camera raw files are TIFF inside and need the tags this would remove, so go by the extension too.
    if data[:4] in (b"II*\0", b"MM\0*", b"II+\0", b"MM\0+") and ext in (".tif", ".tiff"):
        return "tiff"
    if data[4:8] == b"ftyp":
        import image_meta

        fmt = image_meta.detect_format(data)
        return fmt if fmt in ("avif", "heic") else ""
    return ""


def clean_image(data: bytes, fmt: str) -> tuple[bytes, Counter]:
    own = {"png": strip_png, "jpeg": strip_jpeg, "webp": strip_webp}.get(fmt)
    out, actions = own(data) if own else _strip_vendored(fmt, data)
    if out == data:
        return data, Counter()
    return out, _drops(actions)


def _drops(actions: list[str]) -> Counter:
    return Counter(re.sub(r"^drop ", "", a) for a in actions if a.startswith(("drop ", "cleaned "))) or Counter(
        ["metadata"]
    )


def clean_svg(text: str) -> tuple[str, Counter]:
    import xml.etree.ElementTree as ET

    import container_meta

    # Images embedded in the SVG get the same treatment as image files.
    container_meta.strip_png, container_meta.strip_jpeg, container_meta.strip_webp = strip_png, strip_jpeg, strip_webp

    def parses(t: str) -> bool:
        try:
            ET.fromstring(t.encode("utf-8"))
            return True
        except (ET.ParseError, ValueError, LookupError):
            return False

    original = container_meta._strip_xml_declarations
    if re.search(r"<!ENTITY", text, re.I):  # Illustrator files refer to these further down
        container_meta._strip_xml_declarations = lambda t: (t, 0)
    try:
        raw, actions = container_meta.clean_svg(text.encode("utf-8"))
    finally:
        container_meta._strip_xml_declarations = original
    out = raw.decode("utf-8")
    if out == text:
        return text, Counter()
    if parses(text) and not parses(out):
        raise CleanError("removing its metadata would break the SVG")
    return out, _drops(actions)


# ---------------------------------------------------------------------------
# One file
# ---------------------------------------------------------------------------


class Skip(Exception):
    """The file was not checked; the message says why."""


def size_limit(path: str) -> int:
    return MAX_IMAGE if Path(path).suffix.lower() in IMAGE_EXTS else MAX_TEXT


def clean_bytes(data: bytes, path: str, options: dict) -> tuple[bytes, Counter]:
    """Return the cleaned bytes and what was removed. Raises Skip for files that are not handled."""
    ext = Path(path).suffix.lower()
    if not data:
        return data, Counter()

    encoding = "utf-8"
    if data[:2] in (b"\xff\xfe", b"\xfe\xff") and len(data) % 2 == 0:
        encoding = "utf-16-le" if data[0] == 0xFF else "utf-16-be"
    try:
        text = data.decode(encoding)
        if "\0" in text or (encoding == "utf-8" and looks_binary(data) and not data.startswith((b"BM", b"BZh"))):
            text = None
    except UnicodeDecodeError:
        text = None

    if text is not None:
        found: Counter = Counter()
        if options["images"] and ext == ".svg" and encoding == "utf-8":
            text, found = clean_svg(text)
        if options["text"]:
            mark = text[:1] if encoding != "utf-8" else ""  # UTF-16 cannot be read without its mark
            cleaned, more = clean_text(text[len(mark) :], ext)
            text = mark + cleaned
            found += more
        return text.encode(encoding), found

    fmt = image_format(data, ext)
    if fmt:
        return clean_image(data, fmt) if options["images"] else (data, Counter())
    if ext in IMAGE_EXTS:
        raise CleanError("it is not a valid image of its type")
    raise Skip("not text or a supported image")


# ---------------------------------------------------------------------------
# Git
# ---------------------------------------------------------------------------


def git(*args: str, data: bytes | None = None, index: str | None = None, check: bool = True) -> bytes:
    env = {**os.environ, "GIT_INDEX_FILE": index} if index else None
    p = subprocess.run(["git", *args], input=data, capture_output=True, env=env, creationflags=NO_WINDOW, check=False)
    if check and p.returncode:
        raise CleanError(f"git {args[0]} failed: {os.fsdecode(p.stderr).strip()}")
    return p.stdout


def names(raw: bytes) -> list[str]:
    return [os.fsdecode(n) for n in raw.split(b"\0") if n]


def staged_new_files() -> dict[str, tuple[str, str]]:
    """Files in the index but not in the last commit, as {path: (mode, blob)}. Moved files are not new."""
    head = git("rev-parse", "--verify", "--quiet", "HEAD", check=False).strip().decode()
    base = head or git("hash-object", "-t", "tree", "-w", "--stdin", data=b"").strip().decode()
    args = ("diff-index", "--cached", "--raw", "--no-abbrev", "-z", "-M90%", "--diff-filter=A")
    parts = names(git(*args, base, "--"))
    found = {}
    for meta, path in zip(parts[::2], parts[1::2]):
        _old_mode, mode, _old_blob, blob, _status = meta.split(" ")
        if mode in ("100644", "100755"):  # not symlinks or submodules
            found[path] = (mode, blob)
    # While a merge is being committed, files brought in by the other branch are already in the repository.
    if found and git("rev-parse", "--verify", "--quiet", "MERGE_HEAD", check=False).strip():
        merged = names(git("ls-tree", "-r", "-z", "--name-only", "--full-tree", "MERGE_HEAD"))
        for path in merged:
            found.pop(path, None)
    return found


def excluded(paths: list[str]) -> set[str]:
    out = {p for p in paths if Path(p).name.lower() in LOCKFILES or "node_modules" in Path(p).parts}
    if os.path.isfile(IGNORE_FILE):
        for kind in ("--cached", "--others"):
            out.update(names(git("ls-files", "-z", kind, "--ignored", "--exclude-from=" + IGNORE_FILE)))
    return out


def blob_sizes(blobs: list[str]) -> dict[str, int]:
    out = git("cat-file", "--batch-check=%(objectname) %(objectsize)", data="\n".join(blobs).encode() + b"\n")
    return {name: int(size) for name, size in (line.split() for line in out.decode().splitlines())}


def long_path(path: Path) -> str:
    full = os.path.abspath(path)
    return "\\\\?\\" + full if os.name == "nt" and not full.startswith("\\\\") else full


def read_staged(path: str, blob: str, size: int) -> tuple[bytes, bool]:
    """Staged content, and whether it is kept in Git LFS (then the real file is read, not the pointer)."""
    if size > size_limit(path):
        raise Skip("larger than the size limit")
    data = git("cat-file", "blob", blob)
    if not data.startswith(LFS_POINTER):
        return data, False
    m = re.search(rb"^size (\d+)", data, re.M)
    if m and int(m.group(1)) > size_limit(path):
        raise Skip("larger than the size limit")
    data = git("cat-file", "--filters", f"--path={path}", blob)
    if data.startswith(LFS_POINTER):
        raise Skip("its Git LFS content is not on this computer")
    return data, True


def write_file(path: str, data: bytes) -> None:
    target = long_path(Path(path))
    mode = os.stat(target).st_mode
    fd, tmp = tempfile.mkstemp(prefix=".devassist-", dir=os.path.dirname(target))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.chmod(tmp, mode)
        os.replace(tmp, target)
    except BaseException:
        os.unlink(tmp)
        raise


# ---------------------------------------------------------------------------
# A run
# ---------------------------------------------------------------------------


def run(command: str, home: Path, backups: Path) -> dict:
    options = {"text": True, "images": True}
    try:
        saved = json.loads((home / "config.json").read_text("utf-8"))
        options = {k: bool(saved.get(k, True)) for k in options}
    except FileNotFoundError:
        pass

    staged = staged_new_files()
    paths = list(staged)
    if command != "hook":
        paths += names(git("ls-files", "-z", "--others", "--exclude-standard"))
    if not paths:
        return {"total": 0, "changed": [], "skipped": []}
    skip = excluded(paths)
    paths = sorted(p for p in paths if p not in skip)
    sizes = blob_sizes([staged[p][1] for p in paths if p in staged]) if staged else {}

    total, changed, skipped, errors = 0, [], [], []
    work = []  # (path, staged before, staged after, in LFS, disk before, disk after)
    for path in paths:
        total += 1
        found: Counter = Counter()
        try:
            before = after = disk = new_disk = None
            lfs = False
            if path in staged:
                blob = staged[path][1]
                before, lfs = read_staged(path, blob, sizes[blob])
                after, found = clean_bytes(before, path, options)
            full = long_path(Path(path))
            if os.path.isfile(full) and not os.path.islink(path):
                if os.path.getsize(full) > size_limit(path):
                    raise Skip("larger than the size limit")
                disk = Path(full).read_bytes()
                new_disk, on_disk = clean_bytes(disk, path, options)
                found |= on_disk  # usually the same content twice, so take the larger count
        except Skip as e:
            skipped.append({"path": path, "reason": str(e)})
            continue
        except Exception as e:  # noqa: BLE001 - one unreadable file must not hide the others
            errors.append(f"{path}: {e or type(e).__name__}")
            continue
        if before != after or disk != new_disk:
            changed.append({"path": path, "removed": [{"what": k, "count": n} for k, n in found.most_common()]})
            work.append((path, before, after, lfs, disk, new_disk))
    result = {"total": total, "changed": changed, "skipped": skipped}
    if errors:
        raise CleanError("could not check " + "; ".join(errors))
    if command != "inspect" and work:
        result["backup"] = str(apply(work, staged, backups))
    return result


def apply(work: list[tuple], staged: dict[str, tuple[str, str]], backups: Path) -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    folder = backups / stamp
    n = 1
    while folder.exists():
        n += 1
        folder = backups / f"{stamp}-{n}"
    for path, before, after, _lfs, disk, new_disk in work:
        same = disk is not None and before is not None and disk.replace(b"\r\n", b"\n") == before.replace(b"\r\n", b"\n")
        for kind, old, new in (("staged", None if same else before, after), ("disk", disk, new_disk)):
            if old is None or (old == new and not same):
                continue
            target = long_path(folder / kind / path)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            Path(target).write_bytes(old)

    entries = []
    for path, before, after, lfs, _disk, _new_disk in work:
        if before != after:
            args = ["hash-object", "-w", "--stdin"] + ([f"--path={path}"] if lfs else [])
            blob = git(*args, data=after).strip()
            entries.append(staged[path][0].encode() + b" " + blob + b"\t" + os.fsencode(path) + b"\0")
    for path, _before, _after, _lfs, disk, new_disk in work:
        if disk != new_disk:
            write_file(path, new_disk)
    if entries:
        indexes = [None]
        # "git commit <files>" commits from a temporary index and has already prepared the next real one as
        # index.lock. Both need the clean version, or the old one would come back as a staged change.
        if os.path.basename(os.environ.get("GIT_INDEX_FILE", "")).startswith("next-index-"):
            lock = os.path.join(os.fsdecode(git("rev-parse", "--absolute-git-dir")).strip(), "index.lock")
            if os.path.exists(lock):
                indexes.append(lock)
        for index in indexes:
            git("update-index", "-z", "--index-info", data=b"".join(entries), index=index)
            git("update-index", "-q", "--refresh", index=index, check=False)

    old = sorted((d for d in backups.iterdir() if d.is_dir()), key=lambda d: d.stat().st_mtime)
    for d in old[:-KEEP_BACKUPS]:
        shutil.rmtree(long_path(d), ignore_errors=True)
    return folder


def summary(result: dict) -> list[str]:
    if result.get("error"):
        return [f"DevAssist: commit stopped, new files were not cleaned: {result['error']}",
                "  Fix the problem, list the file in .devassistignore, or skip this check with: git commit --no-verify"]  # fmt: skip
    if not result["changed"] and not result["skipped"]:
        return []
    lines = [f"DevAssist: cleaned {len(result['changed'])} of {result['total']} new file(s)."]
    for f in result["changed"][:20]:
        lines.append(f"  {f['path']}: " + ", ".join(f"{r['what']} x{r['count']}" for r in f["removed"][:5]))
    if len(result["changed"]) > 20:
        lines.append(f"  ...and {len(result['changed']) - 20} more")
    if result["skipped"]:
        lines.append(f"  Not checked: {len(result['skipped'])}")
        lines += [f"    {f['path']} ({f['reason']})" for f in result["skipped"][:10]]
        if len(result["skipped"]) > 10:
            lines.append(f"    ...and {len(result['skipped']) - 10} more")
    if result.get("backup"):
        lines.append(f"  Originals: {result['backup']}")
    return lines


def clean_pictures(pictures: dict[str, str]) -> dict:
    """Clean pictures that DevAssist made itself. Nothing is read from or written to the disk."""
    files = []
    for name, content in pictures.items():
        try:
            data, removed = clean_bytes(base64.b64decode(content), name, {"text": False, "images": True})
        except (CleanError, Skip) as e:
            raise CleanError(f"{name}: {e}") from e
        files.append({
            "name": name,
            "content": base64.b64encode(data).decode("ascii"),
            "removed": [{"what": what, "count": count} for what, count in removed.items()],
        })
    return {"files": files}


def main() -> int:
    command = sys.argv[1] if len(sys.argv) == 2 else ""
    if command == "pictures":
        try:
            result = clean_pictures(json.load(sys.stdin))
        except Exception as e:  # noqa: BLE001 - whatever went wrong, say so
            result = {"error": str(e) or type(e).__name__}
        print(json.dumps(result))
        return 1 if result.get("error") else 0
    if command not in ("hook", "inspect", "clean"):
        print(__doc__, file=sys.stderr)
        return 2
    home = None
    try:
        common = Path(os.fsdecode(git("rev-parse", "--git-common-dir")).rstrip("\r\n")).resolve()
        home = common / "devassist"
        # Git reports paths from the top of the repository, so work from there.
        top = os.fsdecode(git("rev-parse", "--show-toplevel")).rstrip("\r\n")
        if os.environ.get("GIT_INDEX_FILE"):
            os.environ["GIT_INDEX_FILE"] = os.path.abspath(os.environ["GIT_INDEX_FILE"])
        os.chdir(top)
        result = run(command, home, common / "devassist-backup")
    except Exception as e:  # noqa: BLE001 - whatever went wrong, say so and stop the commit
        result = {"error": str(e) or type(e).__name__}
    if command == "hook":
        print("\n".join(summary(result)), end="\n" if summary(result) else "", file=sys.stderr)
        if home and (result.get("error") or result["total"]):
            try:  # read by DevAssist in VS Code to show the result
                home.mkdir(exist_ok=True)
                (home / "last-run.json").write_text(json.dumps({**result, "time": time.time()}), "utf-8")
            except OSError:
                pass
    else:
        print(json.dumps(result))
    return 1 if result.get("error") else 0


if __name__ == "__main__":
    raise SystemExit(main())
