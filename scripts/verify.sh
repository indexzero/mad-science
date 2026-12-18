#!/bin/bash

set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$repo_root/var"
cd "$repo_root"

if [ "${1:-}" = "--static" ]; then
  printf 'INFO  live permission preflight skipped by --static\n'
elif [ $# -ne 0 ]; then
  printf 'usage: %s [--static]\n' "$0" >&2
  exit 64
else
  ./scripts/preflight.sh 2>&1 | tee var/preflight.txt
fi

xcodegen generate 2>&1 | tee var/xcodegen.log
xcodebuild \
  -project A11yHarness.xcodeproj \
  -scheme A11yHarness \
  -configuration Debug \
  -destination 'platform=macOS' \
  -derivedDataPath var/DerivedData \
  test 2>&1 | tee var/xcodebuild-test.log

printf '\nVerification passed.\n'
