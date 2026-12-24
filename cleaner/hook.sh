#!/bin/sh
# Installed by DevAssist and run by the pre-commit hook. Turn it off in DevAssist's Settings.
home="$(git rev-parse --git-common-dir)/devassist"
for python in "py -3" python3 python; do
  # Not quoted: "py -3" is a command and its argument. The version test also rejects the Microsoft Store stub.
  if $python -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
    exec $python -I -B -X utf8 "$home/cleaner/devassist_clean.py" hook
  fi
done
echo "DevAssist: commit stopped, Python 3.10 or later was not found, so new files could not be cleaned." >&2
echo "  Install Python, turn off 'Clean new files' in DevAssist's Settings, or use: git commit --no-verify" >&2
exit 1
