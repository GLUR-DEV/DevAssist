# Vendored: watermarks-remover

`common.py`, `text_unicode.py`, `image_meta.py` and `container_meta.py` are unmodified copies from
https://github.com/guillaumemeyer/watermarks-remover (commit 321d93d), under the MIT license in `LICENSE`.

`../devassist_clean.py` calls only their offline parsing and stripping functions. The optional exiftool, c2patool,
SynthID scoring and pixel regeneration code in these files is never called.
