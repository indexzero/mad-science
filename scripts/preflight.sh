#!/bin/bash

set -u

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$repo_root/var"

failures=0

pass() {
  printf 'PASS  %s\n' "$1"
}

note() {
  printf 'INFO  %s\n' "$1"
}

fail() {
  printf 'FAIL  %s\n' "$1" >&2
  printf '      Remediation: %s\n' "$2" >&2
  failures=$((failures + 1))
}

if [ "$(uname -s)" = "Darwin" ]; then
  macos_version="$(sw_vers -productVersion)"
  macos_build="$(sw_vers -buildVersion)"
  pass "macOS ${macos_version} (${macos_build})"
else
  fail "This host is not macOS." "Run the harness on a Darwin host."
fi

if command -v xcodebuild >/dev/null 2>&1; then
  xcode_version="$(xcodebuild -version | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
  pass "${xcode_version}"
else
  fail "xcodebuild is unavailable." "Install Xcode and select it with xcode-select."
fi

has_xcodegen=false
if command -v xcodegen >/dev/null 2>&1; then
  has_xcodegen=true
  pass "$(xcodegen --version)"
else
  fail "XcodeGen is unavailable." "Install it with: brew install xcodegen"
fi

safari_plist="/Applications/Safari.app/Contents/Info.plist"
if [ -r "$safari_plist" ]; then
  safari_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$safari_plist" 2>/dev/null || true)"
  if [ -n "$safari_version" ]; then
    pass "Safari ${safari_version}"
  else
    fail "Safari's version is unreadable." "Reinstall or repair /Applications/Safari.app."
  fi
else
  fail "/Applications/Safari.app is missing." "Install Safari in /Applications."
fi

if command -v node >/dev/null 2>&1; then
  pass "Node $(node --version)"
else
  fail "Node is unavailable." "Install Node 22 or later."
fi

if [ "$has_xcodegen" = true ]; then
  if ! "$repo_root/scripts/permissions.sh" --verify; then
    fail "One or more runtime permissions are unavailable." \
      "Run ./scripts/permissions.sh --grant from the terminal that will run the harness."
  fi
else
  note "AXorcist and Peekaboo package probes deferred until XcodeGen is installed"
fi

if [ -d /System/Library/StagedFrameworks/Safari ]; then
  note "Staged Safari frameworks: present at /System/Library/StagedFrameworks/Safari"
else
  note "Staged Safari frameworks: absent"
fi

if [ "$failures" -ne 0 ]; then
  printf '\nPreflight failed with %d unmet requirement(s).\n' "$failures" >&2
  exit 1
fi

printf '\nPreflight passed.\n'
