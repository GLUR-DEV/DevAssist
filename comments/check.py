#!/usr/bin/env python3
"""DevAssist: stop a commit that has new files without comments.

Run by the pre-commit hook (see hook.sh). "New" means not in the last commit. A new file passes when it is listed in
.devassist-comments.json, which DevAssist writes when it comments a file or when the user marks one as done. The
rules for which files count come from comments.json, written by comments.js. Nothing is changed and no AI is used.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


class CheckError(Exception):
    """A problem to show to the user as it is."""


def git(*args: str, data: bytes | None = None, check: bool = True) -> bytes:
    p = subprocess.run(["git", *args], input=data, capture_output=True, creationflags=NO_WINDOW, check=False)
    if check and p.returncode:
        raise CheckError(f"git {args[0]} failed: {os.fsdecode(p.stderr).strip()}")
    return p.stdout


def names(raw: bytes) -> list[str]:
    return [os.fsdecode(n) for n in raw.split(b"\0") if n]


def staged_new_files() -> dict[str, str]:
    """New files in this commit as {path: blob}, the same ones that devassist_clean.py cleans."""
    head = git("rev-parse", "--verify", "--quiet", "HEAD", check=False).strip().decode()
    base = head or git("hash-object", "-t", "tree", "-w", "--stdin", data=b"").strip().decode()
    parts = names(git("diff-index", "--cached", "--raw", "--no-abbrev", "-z", "-M90%", "--diff-filter=A", base, "--"))
    found = {}
    for meta, path in zip(parts[::2], parts[1::2]):
        _old_mode, mode, _old_blob, blob, _status = meta.split(" ")
        if mode in ("100644", "100755"):
            found[path] = blob
    if found and git("rev-parse", "--verify", "--quiet", "MERGE_HEAD", check=False).strip():
        for path in names(git("ls-tree", "-r", "-z", "--name-only", "--full-tree", "MERGE_HEAD")):
            found.pop(path, None)
    return found


def code_hash(text: str, prefixes: tuple[str, ...]) -> str:
    """The same fingerprint as codeHash in comments.js."""
    lines = (line.strip(" \t\r") for line in text.replace("\ufeff", "", 1).split("\n"))
    code = "\n".join(line for line in lines if line and line != "*" and not line.startswith(prefixes))
    return hashlib.sha256(code.encode("utf-8")).hexdigest()[:16]


def read_tracking(name: str) -> dict:
    try:
        files = json.loads(Path(name).read_text("utf-8"))["files"]
        if isinstance(files, dict):
            return files
    except FileNotFoundError:
        return {}
    except (ValueError, KeyError, TypeError):
        pass
    raise CheckError(f"{name} can't be read. Fix it (for example a merge conflict), or delete it to start again.")


def run(rules: dict) -> dict:
    staged = staged_new_files()
    skip = re.compile(rules["skip"], re.I)
    wanted = {}
    for path in staged:
        name = path.rsplit("/", 1)[-1].lower()
        prefixes = rules["names"].get(name) or rules["extensions"].get(os.path.splitext(name)[1])
        if prefixes and not skip.search(path):
            wanted[path] = tuple(prefixes)
    if wanted and os.path.isfile(rules["ignore"]):
        for path in names(git("ls-files", "-z", "--cached", "--ignored", "--exclude-from=" + rules["ignore"])):
            wanted.pop(path, None)
    result = {"missing": [], "changed": [], "unstaged": False}
    if not wanted:
        return result

    tracking = read_tracking(rules["tracking"])
    known = {e.get("code") for p, e in tracking.items() if not os.path.exists(p)}  # moved files
    generated = re.compile(rules["generated"], re.I)
    for path in sorted(wanted):
        data = git("cat-file", "blob", staged[path])
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            continue
        if len(data) > rules["maxFile"] or "\0" in text or not text.strip() or generated.search(text[:1000]):
            continue
        code = code_hash(text, wanted[path])
        entry = tracking.get(path)
        if entry is None and code not in known:
            result["missing"].append(path)
        elif entry is not None and entry.get("code") != code:
            result["changed"].append(path)
    if tracking and not result["missing"]:
        result["unstaged"] = bool(git("status", "--porcelain", "--", rules["tracking"])[1:2].strip())
    return result


def summary(result: dict, rules: dict) -> list[str]:
    if result.get("error"):
        return [f"DevAssist: commit stopped, new files could not be checked for comments: {result['error']}",
                "  Fix the problem, or skip this check with: git commit --no-verify"]  # fmt: skip
    lines = []
    if result["missing"]:
        lines.append(f"DevAssist: commit stopped, {len(result['missing'])} new file(s) have no comments yet:")
        lines += [f"  {p}" for p in result["missing"][:20]]
        if len(result["missing"]) > 20:
            lines.append(f"  ...and {len(result['missing']) - 20} more")
        lines.append("  In VS Code, click 'Comment files' in DevAssist, review, stage and commit again.")
        lines.append(f"  Or list the file in {rules['ignore']}, or skip this check with: git commit --no-verify")
        return lines
    if result["changed"]:
        lines.append("DevAssist: changed since they were commented: " + ", ".join(result["changed"][:10]))
    if result["unstaged"]:
        lines.append(f"DevAssist: {rules['tracking']} has changes that are not in this commit.")
    return lines


def main() -> int:
    home = None
    rules: dict = {}
    try:
        common = Path(os.fsdecode(git("rev-parse", "--git-common-dir")).rstrip("\r\n")).resolve()
        home = common / "devassist"
        rules = json.loads((home / "comments.json").read_text("utf-8"))["rules"]
        top = os.fsdecode(git("rev-parse", "--show-toplevel")).rstrip("\r\n")
        if os.environ.get("GIT_INDEX_FILE"):
            os.environ["GIT_INDEX_FILE"] = os.path.abspath(os.environ["GIT_INDEX_FILE"])
        os.chdir(top)
        result = run(rules)
    except Exception as e:  # noqa: BLE001 - whatever went wrong, say so and stop the commit
        result = {"error": str(e) or type(e).__name__}
    lines = summary(result, rules)
    if lines:
        print("\n".join(lines), file=sys.stderr)
        if home:
            try:  # read by DevAssist in VS Code to show the result
                (home / "last-check.json").write_text(json.dumps({**result, "time": time.time()}), "utf-8")
            except OSError:
                pass
    return 1 if result.get("error") or result.get("missing") else 0


if __name__ == "__main__":
    raise SystemExit(main())
