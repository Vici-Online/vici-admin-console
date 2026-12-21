#!/usr/bin/env bash
# Checks next-version.sh. Exits non-zero on the first wrong answer.
set -euo pipefail
cd "$(dirname "$0")"
check() { # check <expected> <current> <subjects>
    local got
    got=$(printf '%s\n' "$3" | ./next-version.sh "$2")
    [ "$got" = "$1" ] || { echo "FAIL: '$3' from $2: expected '$1', got '$got'"; exit 1; }
}
check 1.2.4 1.2.3 'fix: a'
check 1.2.4 1.2.3 'patch: a'
check 1.3.0 1.2.3 $'fix: a\nfeat: b'
check 1.3.0 1.2.3 'minor: b'
check 2.0.0 1.2.3 $'feat: b\nmajor: c\nfix: a'
check ''    1.2.3 $'docs: a\nchore: b\nci: c'
check ''    1.2.3 'Fix the thing where feat: appears mid-subject'
check ''    1.2.3 ''
echo "next-version: all checks passed"
