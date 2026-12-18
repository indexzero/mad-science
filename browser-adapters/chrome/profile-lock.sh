#!/bin/bash
# Says whether a running Google Chrome holds a user data directory.
#
#   browser-adapters/chrome/profile-lock.sh <profile-dir> <chrome-binary>
#
# Chrome marks a user data directory as in use with SingletonLock, a symbolic
# link whose target is <host>-<pid>. A Chrome that crashes leaves the link
# behind, and the PID it names can later belong to any process. The link alone
# therefore proves nothing. The profile is held only when that PID is, right
# now, a process started from <chrome-binary> with
# --user-data-dir=<profile-dir>.
#
# Exit status and output:
#   0   nothing holds the profile. When a stale link was found, one line on
#       stderr names the file and what it points at.
#   75  a Chrome holds the profile. Its PID is the one line on stdout.
#   64  usage error.
#
# This script reads the link and asks ps about one PID. It removes nothing,
# signals nothing, and starts nothing.

set -euo pipefail

if [ $# -ne 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
  printf 'usage: %s <profile-dir> <chrome-binary>\n' "$0" >&2
  exit 64
fi

profile="$1"
chrome="$2"
lock="$profile/SingletonLock"

if [ ! -L "$lock" ]; then
  exit 0
fi

holder="$(readlink "$lock")"
holder_pid="${holder##*-}"

# ps exits 1 for a PID that is not running. That is an answer, not a failure.
# `comm` is the program the process was started as, whole, spaces included;
# `command` is that followed by its arguments.
program=''
command_line=''
if [[ "$holder_pid" =~ ^[0-9]+$ ]]; then
  program="$(ps -ww -p "$holder_pid" -o comm= 2>/dev/null || true)"
  command_line="$(ps -ww -p "$holder_pid" -o command= 2>/dev/null || true)"
fi

# The browser process is the one started as exactly this binary, with exactly
# this directory. The switch must begin after a space and end at a space or at
# the end of the line, so a directory whose path merely starts with the same
# text does not match.
if [ "$program" = "$chrome" ]; then
  arguments="${command_line#"$chrome"}"
  switch="--user-data-dir=$profile"
  case "$arguments" in
    *" $switch" | *" $switch "*)
      printf '%s\n' "$holder_pid"
      exit 75
      ;;
  esac
fi

if [[ "$holder_pid" =~ ^[0-9]+$ ]]; then
  printf 'Ignoring a stale profile lock: %s names %s, and PID %s is not Google Chrome running on this profile. The file is left as it is.\n' \
    "$lock" "$holder" "$holder_pid" >&2
else
  printf 'Ignoring a profile lock that names no process: %s points at %s. The file is left as it is.\n' \
    "$lock" "$holder" >&2
fi
exit 0
