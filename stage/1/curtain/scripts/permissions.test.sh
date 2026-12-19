#!/usr/bin/env bash
# Exercise the installed-copy flow in a temporary account with a fake Settings opener.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
binary="$scratch/Library/Application Support/family.curtain/bin/curtain"
mkdir -p "$scratch/bin" "$scratch/release build"

check() {
  local expected=$1 actual=0
  shift
  HOME="$scratch" PATH="$scratch/bin:$PATH" ./permissions.sh "$@" >"$scratch/output" 2>&1 || actual=$?
  if [[ "$actual" -ne "$expected" ]]; then
    cat "$scratch/output" >&2
    echo "Expected exit $expected for $*, got $actual" >&2
    exit 1
  fi
}

check 1 --verify installed
[[ ! -e "$scratch/Library" ]]
grep -Fq -- '--grant installed' "$scratch/output"

cat >"$scratch/release build/curtain" <<'PROBE'
#!/bin/sh
[ "$#" -eq 2 ] && [ "$1" = --check-curtain-permission ] || exit 64
[ -f "$HOME/$2" ] || exit 77
PROBE
cat >"$scratch/bin/swift" <<'SWIFT'
#!/bin/sh
case "$*" in
  'build -c debug --product curtain') exit 0 ;;
  'build -c release --product curtain') echo build >>"$HOME/builds" ;;
  'build -c release --show-bin-path') echo "$HOME/release build" ;;
  *) exit 1 ;;
esac
SWIFT
cat >"$scratch/bin/launchctl" <<'LAUNCH'
#!/bin/sh
touch "$HOME/launchctl-called"
exit 1
LAUNCH
cat >"$scratch/bin/open" <<'OPEN'
#!/bin/sh
echo "$1" >>"$HOME/opened"
OPEN
chmod +x "$scratch/bin/open" "$scratch/bin/swift" "$scratch/bin/launchctl"

check 0 --grant debug </dev/null
[[ ! -e "$scratch/Library" && ! -e "$scratch/opened" ]]
check 77 --grant installed <<<q
cmp "$scratch/release build/curtain" "$binary"
[[ -x "$binary" && ! -e "$scratch/Library/LaunchAgents" && ! -e "$scratch/launchctl-called" ]]
[[ "$(<"$scratch/opened")" == 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility' ]]
: >"$scratch/opened"
check 77 --verify installed
[[ ! -s "$scratch/opened" ]]

# Simulate the owner enabling Input Monitoring before the re-check.
cat >>"$scratch/bin/open" <<'GRANT'
touch "$HOME/input-monitoring"
GRANT
check 0 --grant installed --input-monitoring <<<''
[[ "$(tail -n 1 "$scratch/opened")" == 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent' ]]
check 0 --verify installed --input-monitoring
check 0 --grant installed --input-monitoring </dev/null
[[ "$(wc -l <"$scratch/opened")" -eq 1 ]]
[[ "$(<"$scratch/builds")" == build ]]

# An older executable would start the app even when given arguments.
cat >"$binary" <<'OLD'
#!/bin/sh
touch "$HOME/started"
OLD
check 1 --verify installed
[[ ! -e "$scratch/started" ]]
echo "permissions.test.sh: PASS"
