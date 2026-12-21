#!/usr/bin/env bash
# Prints the next version for the commit subjects on stdin, or nothing when
# none of them asks for a release.
#   usage: git log --no-merges --format=%s v1.2.3..HEAD | next-version.sh 1.2.3
#   major:          -> 2.0.0
#   minor: / feat:  -> 1.3.0
#   patch: / fix:   -> 1.2.4
set -euo pipefail
IFS=. read -r major minor patch <<<"$1"
subjects=$(cat)
if grep -Eq '^major: ' <<<"$subjects"; then
    echo "$((major + 1)).0.0"
elif grep -Eq '^(minor|feat): ' <<<"$subjects"; then
    echo "$major.$((minor + 1)).0"
elif grep -Eq '^(patch|fix): ' <<<"$subjects"; then
    echo "$major.$minor.$((patch + 1))"
fi
