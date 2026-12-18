#!/bin/bash
#
# Verifies the harness.
#
#   scripts/verify.sh --static   every check that needs no permission, no
#                                prompt, and no foreground UI
#   scripts/verify.sh            the permission preflight, the static checks,
#                                then live verification (scripts/live.sh)
#
# Every step runs even after an earlier one fails, with two exceptions that
# exist to keep a failed run from doing harm: `xcodebuild test` does not run
# when the generated project has a test host (it would launch the app), and
# live verification does not start unless everything before it passed. Each
# step's output is shown and also written to var/verify/<nn>-<name>.log. One
# summary table is printed at the end and written to var/verify/summary.txt.
#
# What a status means
#   PASS     the step ran and proved what it is for. A test step passes only
#            if its log shows that tests ran: a test command that exits 0
#            after running no test is a FAIL.
#   FAIL     the step ran and failed, ran out of time, or could not run.
#   SKIPPED  the step did not run. A skipped step is not a pass: it is listed,
#            counted, and never reported as verified. `--static` still passes
#            with a skipped step, because the script it would run may not
#            exist yet. The full run does not: it passes only when every step
#            ran and passed.
#
# Every step runs under a watchdog and counts as failed when it runs out of
# time. A11Y_STEP_TIMEOUT is the limit for one step in seconds, default 1800;
# A11Y_LIVE_TIMEOUT is the limit for live verification, default 3600.
#
# A11Y_DERIVED_DATA sets the Xcode build directory; default var/DerivedData.
#
# Exit status: 0 verified, 1 at least one step failed, a step was skipped in
# the full run, or live verification could not run, 64 usage error.

set -uo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$repo_root" || exit 1

usage() {
  printf 'usage: %s [--static]\n' "$0" >&2
  exit 64
}

case $# in
  0) mode=full ;;
  1)
    [ "$1" = "--static" ] || usage
    mode=static
    ;;
  *) usage ;;
esac

# seconds_setting <name> <default>: a whole number of seconds above zero.
seconds_setting() {
  local name="$1" value="${!1:-$2}"
  case "$value" in
    ''|*[!0-9]*|0*)
      printf '%s: %s must be a whole number of seconds greater than zero, not "%s"\n' "$0" "$name" "$value" >&2
      exit 64
      ;;
  esac
  printf '%s' "$value"
}

step_timeout="$(seconds_setting A11Y_STEP_TIMEOUT 1800)" || exit 64
live_timeout="$(seconds_setting A11Y_LIVE_TIMEOUT 3600)" || exit 64

derived="${A11Y_DERIVED_DATA:-var/DerivedData}"
out="var/verify"
adapters="browser-adapters"

mkdir -p "$out"
rm -f "$out"/[0-9][0-9]-*.log "$out/summary.txt"

step_names=()
step_status=()
step_logs=()
number=0
failed=0
skipped=0
last_status=""

record() {
  step_names+=("$(printf '%02d %s' "$1" "$2")")
  step_status+=("$3")
  step_logs+=("$4")
  last_status="$3"
}

# execute <number> <name> <closed|inherit> <none|node|xctest> <seconds> <command...>
#
# Runs one step under the watchdog, shows its output, and keeps it in the
# step's log. A closed step gets no stdin, so nothing can stop to ask a
# question. The fourth argument names the proof a test step owes: its log
# must show that tests ran, or the step fails whatever its exit status.
execute() {
  local index="$1" name="$2" input="$3" proof="$4" limit="$5"
  shift 5
  local log
  log="$(printf '%s/%02d-%s.log' "$out" "$index" "$name")"
  printf '\n==> [%02d] %s\n' "$index" "$name"
  if [ "$input" = closed ]; then
    { printf '$ %s\n' "$*"; node scripts/lib/with-timeout.mjs "$limit" -- "$@" </dev/null; } 2>&1 | tee "$log"
  else
    { printf '$ %s\n' "$*"; node scripts/lib/with-timeout.mjs --stdin inherit "$limit" -- "$@"; } 2>&1 | tee "$log"
  fi
  local status=${PIPESTATUS[0]}
  if [ "$status" -eq 124 ]; then
    printf '<== [%02d] %s TIMED OUT after %s seconds\n' "$index" "$name" "$limit" | tee -a "$log"
  fi
  if [ "$status" -eq 0 ] && [ "$proof" != none ]; then
    local counted
    counted="$(node scripts/lib/test-count.mjs "$proof" "$log" 2>&1)" || status=1
    printf '%s\n' "$counted" | tee -a "$log"
  fi
  if [ "$status" -eq 0 ]; then
    record "$index" "$name" PASS "$log"
  else
    printf '<== [%02d] %s FAILED (exit %s)\n' "$index" "$name" "$status" | tee -a "$log"
    record "$index" "$name" FAIL "$log"
    failed=$((failed + 1))
  fi
}

run_step() {
  local name="$1"
  shift
  number=$((number + 1))
  execute "$number" "$name" closed none "$step_timeout" "$@"
}

# run_test_step <name> <node|xctest> <command...>: a step whose log must show
# that tests ran.
run_test_step() {
  local name="$1" proof="$2"
  shift 2
  number=$((number + 1))
  execute "$number" "$name" closed "$proof" "$step_timeout" "$@"
}

# note_step <name> <FAIL|SKIPPED> <reason>: a step that did not run a command.
note_step() {
  local name="$1" status="$2" reason="$3" log
  number=$((number + 1))
  log="$(printf '%s/%02d-%s.log' "$out" "$number" "$name")"
  printf '\n==> [%02d] %s\n' "$number" "$name"
  printf '%s: %s\n' "$status" "$reason" | tee "$log"
  record "$number" "$name" "$status" "$log"
  if [ "$status" = FAIL ]; then
    failed=$((failed + 1))
  else
    skipped=$((skipped + 1))
  fi
}

has_test_files() {
  [ -d "$1" ] && [ -n "$(find "$1" -name node_modules -prune -o -type f -name '*.test.*' -print 2>/dev/null | sed -n '1p')" ]
}

# A required suite with no test file is a failure, not a pass with 0 tests.
run_required_tests() {
  local name="$1" directory="$2"
  if has_test_files "$directory"; then
    run_test_step "$name" node node --test "$directory/"
  else
    note_step "$name" FAIL "no *.test.* file under $directory/"
  fi
}

# Prints the first of the named scripts browser-adapters/package.json defines.
adapter_script() {
  node scripts/lib/package-script.mjs "$adapters/package.json" "$@" 2>/dev/null
}

run_adapter_script() {
  local name="$1" script="$2" found
  if found="$(adapter_script "$script")"; then
    run_step "$name" pnpm --dir "$adapters" run "$found"
  else
    note_step "$name" SKIPPED "$adapters/package.json defines no \"$script\" script"
  fi
}

# --- preflight (full run only) -------------------------------------------------

if [ "$mode" = full ]; then
  execute 0 preflight inherit none "$step_timeout" ./scripts/preflight.sh
else
  printf 'INFO  live permission preflight skipped by --static\n'
fi

# --- remediation core ------------------------------------------------------------

run_step core-install pnpm --dir core install --frozen-lockfile
run_test_step core-test node pnpm --dir core test
run_step core-build pnpm --dir core run build
run_step core-portability pnpm --dir core run check

# --- fixtures, scripts, and the shared bootstrap ---------------------------------

run_required_tests fixtures-test fixtures
run_required_tests scripts-test scripts/test
# Assemble is also where every rule pack, the allowlist, and the user scripts
# go through the core's own loaders.
run_step assemble node scripts/assemble.mjs

# --- browser adapters: each step only if its script exists -----------------------

if [ -f "$adapters/package.json" ]; then
  run_step adapters-install pnpm --dir "$adapters" install --frozen-lockfile
else
  note_step adapters-install SKIPPED "$adapters/package.json does not exist"
fi
run_adapter_script adapters-build-chrome build:chrome
run_adapter_script adapters-build-safari build:safari
if adapters_test="$(adapter_script test)"; then
  run_test_step adapters-test node pnpm --dir "$adapters" run "$adapters_test"
else
  note_step adapters-test SKIPPED "$adapters/package.json defines no \"test\" script"
fi

if has_test_files "$adapters/safari/test"; then
  run_test_step adapters-safari-test node node --test "$adapters/safari/test/"
else
  note_step adapters-safari-test SKIPPED "no *.test.* file under $adapters/safari/test/"
fi

if safari_check="$(adapter_script check:safari safari:check check-safari)"; then
  run_step adapters-safari-check pnpm --dir "$adapters" run "$safari_check"
elif [ -f "$adapters/safari/check.mjs" ]; then
  run_step adapters-safari-check node "$adapters/safari/check.mjs"
else
  note_step adapters-safari-check SKIPPED "neither a check:safari script nor $adapters/safari/check.mjs exists"
fi

# --- forbidden mechanisms ----------------------------------------------------------

run_step check-forbidden node scripts/check-forbidden.mjs

# --- Swift: hostless unit tests ------------------------------------------------------

run_step xcodegen xcodegen generate
run_step swift-tests-hostless node scripts/lib/check-test-host.mjs A11yHarness.xcodeproj/project.pbxproj
if [ "$last_status" = PASS ]; then
  run_test_step xcodebuild-test xctest xcodebuild \
    -project A11yHarness.xcodeproj \
    -scheme A11yHarness \
    -configuration Debug \
    -destination 'platform=macOS' \
    -derivedDataPath "$derived" \
    test
else
  # With a test host, `xcodebuild test` launches the app to host the tests.
  # The guard has to stop that, not only report it.
  note_step xcodebuild-test SKIPPED "not run: the unit tests are not proven hostless, so running them could launch the app"
fi

# --- live verification (full run only) ---------------------------------------------

live_ran=false
live_missing=false
if [ "$mode" = full ]; then
  if [ ! -f scripts/live.sh ]; then
    live_missing=true
    note_step live FAIL "scripts/live.sh does not exist: live verification is not implemented yet"
  elif [ "$failed" -ne 0 ] || [ "$skipped" -ne 0 ]; then
    note_step live SKIPPED "not run: $failed earlier step(s) failed and $skipped did not run"
  else
    number=$((number + 1))
    execute "$number" live inherit none "$live_timeout" bash scripts/live.sh
    live_ran=true
  fi
fi

# --- summary ---------------------------------------------------------------------------

{
  printf '%-26s  %-7s  %s\n' STEP STATUS LOG
  for index in "${!step_names[@]}"; do
    printf '%-26s  %-7s  %s\n' "${step_names[$index]}" "${step_status[$index]}" "${step_logs[$index]}"
  done
} >"$out/summary.txt"

printf '\n'
cat "$out/summary.txt"
printf '\n'

passed=$((${#step_names[@]} - failed - skipped))
printf '%d passed, %d failed, %d skipped. Summary: %s/summary.txt\n' "$passed" "$failed" "$skipped" "$out"
if [ "$skipped" -ne 0 ]; then
  printf '%d step(s) were SKIPPED: they did not run and are not verified.\n' "$skipped"
fi
if [ "$live_missing" = true ]; then
  printf 'Live verification is not implemented yet: scripts/live.sh does not exist. No live check ran, and none is reported as passed.\n'
elif [ "$mode" = full ] && [ "$live_ran" = false ]; then
  printf 'Live verification did not run, and no live check is reported as passed.\n'
fi

if [ "$failed" -ne 0 ]; then
  printf 'Verification FAILED.\n'
  exit 1
fi
if [ "$mode" = static ]; then
  printf 'Static verification passed. Live checks were not part of this run.\n'
  exit 0
fi
if [ "$skipped" -ne 0 ]; then
  # The full run is the completion gate. It cannot close on checks that did
  # not run.
  printf 'Verification FAILED: %d step(s) did not run. The full run passes only when every step ran and passed.\n' "$skipped"
  exit 1
fi
printf 'Verification passed.\n'
exit 0
