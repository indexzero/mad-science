#!/bin/bash
#
# Builds and launches the WKWebView development shell. This is the one
# documented command for running it.
#
#   scripts/run.sh [--no-launch] [--no-userscripts] [url]
#
#   --no-launch       do every step except opening the app
#   --no-userscripts  assemble with no user scripts and tell the app to
#                     run none
#   url               the page to load; default http://127.0.0.1:41731/
#
# The app is opened in the background (`open -g`), so it does not take focus.
# A11Y_DERIVED_DATA sets the Xcode build directory; default var/DerivedData.
#
# Every build step runs under a watchdog with no stdin, so a step that hangs
# ends in a failure instead of a wait. A11Y_STEP_TIMEOUT is the limit for one
# step in seconds, default 1800. The fixture server start has its own limit.
#
# Exit status: 0 done, 64 usage error, 124 a step ran out of time, otherwise
# the failing step's status.

set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$repo_root"

usage() {
  printf 'usage: %s [--no-launch] [--no-userscripts] [url]\n' "$0" >&2
  exit 64
}

launch=true
userscripts=true
url=""
for argument in "$@"; do
  case "$argument" in
    --no-launch) launch=false ;;
    --no-userscripts) userscripts=false ;;
    -*) usage ;;
    *)
      [ -z "$url" ] || usage
      url="$argument"
      ;;
  esac
done

fixture_port="${A11Y_FIXTURE_PORT:-41731}"
url="${url:-http://127.0.0.1:$fixture_port/}"
case "$url" in
  http://*|https://*) ;;
  *)
    printf 'run.sh: the url must start with http:// or https:// (the shell refuses file: navigation)\n' >&2
    exit 64
    ;;
esac

step_timeout="${A11Y_STEP_TIMEOUT:-1800}"
case "$step_timeout" in
  ''|*[!0-9]*|0*)
    printf 'run.sh: A11Y_STEP_TIMEOUT must be a whole number of seconds greater than zero, not "%s"\n' "$step_timeout" >&2
    exit 64
    ;;
esac

derived="${A11Y_DERIVED_DATA:-var/DerivedData}"
case "$derived" in
  /*) derived_abs="$derived" ;;
  *) derived_abs="$repo_root/$derived" ;;
esac
app="$derived_abs/Build/Products/Debug/A11yHarness.app"
log_dir="$repo_root/var/run"
mkdir -p "$log_dir"

printf 'run.sh: root %s\n' "$repo_root"
printf 'run.sh: url  %s\n' "$url"
printf 'run.sh: app  %s\n' "$app"

total=7
current=0
step() {
  current=$((current + 1))
  printf '\n==> [%d/%d] %s\n' "$current" "$total" "$1"
}

# Runs a command with no stdin under the watchdog. Exit status 124 means it
# ran out of time and was stopped, with everything it had started.
bounded() {
  node "$repo_root/scripts/lib/with-timeout.mjs" "$step_timeout" -- "$@" </dev/null
}

# Runs a noisy command with its output in a log; shows the tail if it fails.
quiet() {
  local log="$1" status=0
  shift
  bounded "$@" >"$log" 2>&1 || status=$?
  if [ "$status" -ne 0 ]; then
    printf 'run.sh: failed: %s\n' "$*" >&2
    if [ "$status" -eq 124 ]; then
      printf 'run.sh: the step ran out of time (A11Y_STEP_TIMEOUT=%s seconds) and was stopped\n' "$step_timeout" >&2
    fi
    printf 'run.sh: last lines of %s:\n' "${log#"$repo_root"/}" >&2
    tail -n 40 "$log" >&2
    exit "$status"
  fi
}

step "Install the core's pinned dependencies (pnpm --dir core install --frozen-lockfile)"
bounded pnpm --dir core install --frozen-lockfile

step "Build the fixer core (pnpm --dir core run build)"
bounded pnpm --dir core run build

app_args=(--root "$repo_root" --url "$url")
if [ "$userscripts" = true ]; then
  step "Assemble core/dist/bootstrap.json (node scripts/assemble.mjs)"
  bounded node scripts/assemble.mjs
else
  app_args+=(--no-userscripts)
  step "Assemble core/dist/bootstrap.json with no user scripts (node scripts/assemble.mjs --no-userscripts)"
  bounded node scripts/assemble.mjs --no-userscripts
fi

step "Generate the Xcode project (xcodegen generate)"
quiet "$log_dir/xcodegen.log" xcodegen generate
printf 'log: var/run/xcodegen.log\n'

step "Build scheme A11yHarness into $derived (xcodebuild build)"
quiet "$log_dir/xcodebuild-build.log" xcodebuild \
  -project A11yHarness.xcodeproj \
  -scheme A11yHarness \
  -configuration Debug \
  -destination 'platform=macOS' \
  -derivedDataPath "$derived" \
  build
printf 'log: var/run/xcodebuild-build.log\n'
if [ ! -d "$app" ]; then
  printf 'run.sh: the build finished but %s does not exist\n' "$app" >&2
  exit 1
fi
printf 'app: %s\n' "$app"

step "Start the fixture server (scripts/fixture-server.sh start)"
./scripts/fixture-server.sh start

step "Launch the shell in the background (open -g -n)"
printf 'open -g -n %q --args' "$app"
printf ' %q' "${app_args[@]}"
printf '\n'
if [ "$launch" = false ]; then
  printf 'Not launched: --no-launch. The fixture server is still running; stop it with ./scripts/fixture-server.sh stop\n'
  exit 0
fi
open -g -n "$app" --args "${app_args[@]}"
printf 'Launched. Telemetry: var/telemetry/fixer-events.jsonl. Stop the fixture server with ./scripts/fixture-server.sh stop\n'
