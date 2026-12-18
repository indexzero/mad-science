#!/bin/bash
# Starts the installed Google Chrome on the harness's dedicated profile and
# opens one allowlisted URL. Prints the browser's PID on stdout.
#
#   browser-adapters/chrome/launch.sh <url>
#
# The URL's origin must be in rules/allowlist.json; anything else is refused
# before Chrome starts. This script does not load the extension. Branded
# Chrome ignores --load-extension, and loading the extension is a deliberate
# click by the person at the browser: see README.md beside this file.

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo_root="$(cd "$here/../.." && pwd)"
allowlist="$repo_root/rules/allowlist.json"
profile="$repo_root/var/profiles/chrome"
log="$repo_root/var/profiles/chrome-launch.log"
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

if [ $# -ne 1 ]; then
  printf 'usage: %s <url>\n' "$0" >&2
  exit 64
fi

# check-origin.mjs prints the normalized URL, or the reason it refused on
# stderr. Chrome is given the normalized URL, never the raw argument.
if ! url="$(node "$here/check-origin.mjs" --allowlist "$allowlist" -- "$1")"; then
  exit 1
fi

if [ ! -x "$chrome" ]; then
  printf 'Google Chrome is not installed at %s\n' "$chrome" >&2
  exit 69
fi

mkdir -p "$profile"

# Two Chrome processes cannot share one user data directory. A second start
# would hand its URL to the first and exit, and the PID printed here would be
# dead. profile-lock.sh exits 75 and prints the PID only when the profile's
# lock names a Chrome that is running on this profile right now. A lock left
# by a crash names a PID that may since belong to another process; the helper
# reports that on stderr and this script carries on.
lock_status=0
holder_pid="$("$here/profile-lock.sh" "$profile" "$chrome")" || lock_status=$?
if [ "$lock_status" -eq 75 ]; then
  printf 'Chrome is already running on this profile as PID %s. Quit it, then run this again.\n' "$holder_pid" >&2
  exit 75
elif [ "$lock_status" -ne 0 ]; then
  exit "$lock_status"
fi

# --user-data-dir isolates the profile. --no-first-run is needed on every
# start, not only the first. --force-renderer-accessibility=complete is the
# documented switch that has Chrome build its web accessibility tree for an
# external client, as it does when a screen reader is running.
"$chrome" \
  --user-data-dir="$profile" \
  --profile-directory=Default \
  --no-first-run \
  --no-default-browser-check \
  --force-renderer-accessibility=complete \
  "$url" >>"$log" 2>&1 &

printf '%s\n' "$!"
