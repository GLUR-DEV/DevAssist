#!/bin/sh
# Installed by DevAssist and run by the pre-commit hook. Turn its checks off in DevAssist's Settings.
home="$(git rev-parse --git-common-dir)/devassist"
[ -f "$home/config.json" ] || [ -f "$home/comments.json" ] || exit 0
for python in "py -3" python3 python; do
  # Not quoted: "py -3" is a command and its argument. The version test also rejects the Microsoft Store stub.
  if $python -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
    # Cleaning goes first, because it can change the files that are checked for comments.
    if [ -f "$home/config.json" ]; then
      $python -I -B -X utf8 "$home/cleaner/devassist_clean.py" hook || exit 1
    fi
    if [ -f "$home/comments.json" ]; then
      $python -I -B -X utf8 "$home/comments/check.py" || exit 1
    fi
    exit 0
  fi
done
echo "DevAssist: commit stopped, Python 3.10 or later was not found, so new files could not be checked." >&2
echo "  Install Python, turn off the checks before commit in DevAssist's Settings, or use: git commit --no-verify" >&2
exit 1
