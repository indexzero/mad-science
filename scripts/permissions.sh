#!/bin/bash

set -u

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
probe="$repo_root/var/DerivedData/Build/Products/Debug/A11yProbe"
mode="${1:-}"
status_json=""
failures=0
timed_output=""
build_timeout_seconds="${PERMISSIONS_BUILD_TIMEOUT_SECONDS:-180}"
probe_timeout_seconds="${PERMISSIONS_PROBE_TIMEOUT_SECONDS:-10}"
grant_timeout_seconds="${PERMISSIONS_GRANT_TIMEOUT_SECONDS:-300}"

usage() {
  printf 'usage: %s --verify | --grant\n' "$0" >&2
  exit 64
}

pass() {
  printf 'PASS  %s\n' "$1"
}

fail() {
  printf 'FAIL  %s\n' "$1" >&2
  printf '      Remediation: %s\n' "$2" >&2
  failures=$((failures + 1))
}

info() {
  printf 'INFO  %s\n' "$1"
}

validate_timeout() {
  value="$1"
  name="$2"
  case "$value" in
    ''|*[!0-9]*|0)
      printf 'FAIL  %s must be a positive integer, got: %s\n' "$name" "$value" >&2
      exit 64
      ;;
  esac
}

run_timed_capture() {
  timeout_seconds="$1"
  shift

  output_file="$(mktemp "${TMPDIR:-/tmp}/a11y-permissions-output.XXXXXX")" || return 1
  timeout_file="$(mktemp "${TMPDIR:-/tmp}/a11y-permissions-timeout.XXXXXX")" || {
    rm -f "$output_file"
    return 1
  }
  rm -f "$timeout_file"

  "$@" >"$output_file" 2>&1 &
  command_pid=$!
  (
    sleep "$timeout_seconds"
    if kill -0 "$command_pid" 2>/dev/null; then
      : >"$timeout_file"
      pkill -TERM -P "$command_pid" 2>/dev/null || true
      kill -TERM "$command_pid" 2>/dev/null || true
      sleep 1
      pkill -KILL -P "$command_pid" 2>/dev/null || true
      kill -KILL "$command_pid" 2>/dev/null || true
    fi
  ) &
  watchdog_pid=$!

  command_status=0
  wait "$command_pid" || command_status=$?
  kill "$watchdog_pid" 2>/dev/null || true
  wait "$watchdog_pid" 2>/dev/null || true

  timed_output="$(<"$output_file")"
  rm -f "$output_file"
  if [ -e "$timeout_file" ]; then
    rm -f "$timeout_file"
    return 124
  fi
  rm -f "$timeout_file"
  return "$command_status"
}

probe_is_fresh() {
  [ -x "$probe" ] || return 1
  ! find "$repo_root/probe/Sources" "$repo_root/project.yml" \
    -newer "$probe" -print -quit | grep -q .
}

build_probe_command() {
  cd "$repo_root" || return 1
  xcodegen generate >var/permissions-xcodegen.log 2>&1 &&
    xcodebuild \
      -project A11yHarness.xcodeproj \
      -scheme A11yProbe \
      -configuration Debug \
      -derivedDataPath var/DerivedData \
      build >var/permissions-probe-build.log 2>&1
}

build_probe() {
  mkdir -p "$repo_root/var"

  if probe_is_fresh; then
    info "Using cached A11yProbe."
    return 0
  fi

  if ! command -v xcodegen >/dev/null 2>&1; then
    printf 'FAIL  XcodeGen is unavailable. Install it with: brew install xcodegen\n' >&2
    exit 1
  fi

  info "Building A11yProbe (timeout: ${build_timeout_seconds}s; logs: var/permissions-probe-build.log)."
  run_timed_capture "$build_timeout_seconds" build_probe_command
  build_status=$?
  if [ "$build_status" -eq 124 ]; then
    printf 'FAIL  A11yProbe build timed out after %s seconds.\n' "$build_timeout_seconds" >&2
    printf '      Inspect var/permissions-xcodegen.log and var/permissions-probe-build.log.\n' >&2
    exit 1
  elif [ "$build_status" -ne 0 ]; then
    printf 'FAIL  A11yProbe did not build.\n' >&2
    printf '      Inspect var/permissions-xcodegen.log and var/permissions-probe-build.log.\n' >&2
    exit 1
  fi
  pass "A11yProbe built"
}

refresh_status() {
  run_timed_capture "$probe_timeout_seconds" "$probe" permissions
  probe_status=$?
  status_json="$timed_output"
  if [ "$probe_status" -eq 124 ]; then
    printf 'FAIL  A11yProbe permission check timed out after %s seconds.\n' "$probe_timeout_seconds" >&2
    exit 1
  elif [ "$probe_status" -ne 0 ]; then
    printf 'FAIL  A11yProbe could not read permission state: %s\n' "$status_json" >&2
    exit 1
  fi
}

json_field() {
  field="$1"
  printf '%s' "$status_json" | node -e '
    let input = "";
    process.stdin.on("data", chunk => input += chunk);
    process.stdin.on("end", () => {
      try {
        const value = JSON.parse(input)[process.argv[1]];
        process.stdout.write(String(value));
      } catch {
        process.exit(2);
      }
    });
  ' "$field"
}

verify_safari_javascript() {
  info "Checking Safari JavaScript from Apple Events (timeout: ${probe_timeout_seconds}s)."
  run_timed_capture "$probe_timeout_seconds" "$probe" verify-safari-javascript
  safari_status=$?
  safari_result="$timed_output"
  if [ "$safari_status" -eq 124 ]; then
    safari_result="timed out after ${probe_timeout_seconds} seconds"
    return 1
  fi
  [ "$safari_result" = "a11y-harness-permissions" ]
}

verify_all() {
  failures=0
  info "Checking permission state (timeout: ${probe_timeout_seconds}s)."
  refresh_status

  if [ "$(json_field accessibility)" = "true" ]; then
    pass "Accessibility"
  else
    fail "Accessibility is not granted." \
      "Run ./scripts/permissions.sh --grant from the terminal that will run the harness."
  fi

  if [ "$(json_field screenRecording)" = "true" ]; then
    pass "Screen & System Audio Recording"
  else
    fail "Screen & System Audio Recording is not granted." \
      "Run ./scripts/permissions.sh --grant from the terminal that will run the harness."
  fi

  automation_state="$(json_field safariAutomation)"
  automation_status="$(json_field safariAutomationStatus)"
  case "$automation_state" in
    granted)
      pass "Automation access to Safari"
      if verify_safari_javascript; then
        pass "Safari JavaScript from Apple Events"
      else
        fail "Safari rejected JavaScript from Apple Events (${safari_result})." \
          "In Safari, enable Settings > Advanced > Show features for web developers, then Develop > Allow JavaScript from Apple Events. Keep a Safari window open."
      fi
      ;;
    consentRequired)
      fail "Automation access to Safari has not been requested (${automation_status})." \
        "Run ./scripts/permissions.sh --grant."
      ;;
    denied)
      fail "Automation access to Safari is denied (${automation_status})." \
        "Run ./scripts/permissions.sh --grant, which will open Privacy & Security > Automation."
      ;;
    targetNotRunning)
      fail "Safari is not running (${automation_status})." \
        "Open Safari with a browser window, then rerun this command."
      ;;
    *)
      fail "Safari Automation state is unknown (${automation_status})." \
        "Open Safari, then inspect A11yProbe and the macOS privacy settings."
      ;;
  esac

  if [ "$failures" -ne 0 ]; then
    printf '\nPermission verification failed with %d unmet requirement(s).\n' "$failures" >&2
    return 1
  fi

  printf '\nPermission verification passed.\n'
}

wait_for_boolean() {
  field="$1"
  label="$2"
  attempt=0
  while [ "$attempt" -lt 20 ]; do
    refresh_status
    if [ "$(json_field "$field")" = "true" ]; then
      pass "$label"
      return 0
    fi
    sleep 0.5
    attempt=$((attempt + 1))
  done
  return 1
}

wait_for_manual_boolean() {
  field="$1"
  label="$2"
  pane="$3"
  instructions="$4"

  open "$pane"
  while true; do
    printf '%s\n' "$instructions"
    printf 'Press Return to re-check, or type q and Return to stop: '
    IFS= read -r answer
    if [ "$answer" = "q" ] || [ "$answer" = "Q" ]; then
      return 1
    fi
    refresh_status
    if [ "$(json_field "$field")" = "true" ]; then
      pass "$label"
      return 0
    fi
    printf 'Still not granted.\n'
  done
}

grant_boolean() {
  field="$1"
  label="$2"
  request_command="$3"
  pane="$4"
  instructions="$5"

  refresh_status
  if [ "$(json_field "$field")" = "true" ]; then
    pass "$label already granted"
    return 0
  fi

  info "Requesting $label; macOS may show a consent dialog or open System Settings."
  run_timed_capture "$grant_timeout_seconds" "$probe" "$request_command"
  request_status=$?
  printf '%s\n' "$timed_output" >"$repo_root/var/permissions-${request_command}.log"
  if [ "$request_status" -eq 124 ]; then
    info "$label request timed out after ${grant_timeout_seconds}s; opening System Settings."
  fi
  if wait_for_boolean "$field" "$label"; then
    return 0
  fi

  wait_for_manual_boolean "$field" "$label" "$pane" "$instructions"
}

wait_for_safari_automation() {
  attempt=0
  while [ "$attempt" -lt 20 ]; do
    refresh_status
    if [ "$(json_field safariAutomation)" = "granted" ]; then
      pass "Automation access to Safari"
      return 0
    fi
    sleep 0.5
    attempt=$((attempt + 1))
  done
  return 1
}

grant_safari_automation() {
  if ! pgrep -x Safari >/dev/null 2>&1; then
    info "Starting Safari in the background so macOS can evaluate Automation consent."
    open -gj -a Safari
    attempt=0
    while ! pgrep -x Safari >/dev/null 2>&1; do
      sleep 0.5
      attempt=$((attempt + 1))
      if [ "$attempt" -ge 20 ]; then
        printf 'FAIL  Safari did not start.\n' >&2
        return 1
      fi
    done
  fi

  refresh_status
  if [ "$(json_field safariAutomation)" != "granted" ]; then
    info "Requesting Automation access to Safari."
    run_timed_capture "$grant_timeout_seconds" "$probe" request-safari-automation
    request_status=$?
    printf '%s\n' "$timed_output" >"$repo_root/var/permissions-request-safari-automation.log"
    if [ "$request_status" -eq 124 ]; then
      info "Safari Automation request timed out after ${grant_timeout_seconds}s; opening System Settings."
    fi
    if ! wait_for_safari_automation; then
      open 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation'
      while true; do
        printf '%s\n' "In Privacy & Security > Automation, allow this terminal or A11yProbe to control Safari."
        printf 'Press Return to re-check, or type q and Return to stop: '
        IFS= read -r answer
        if [ "$answer" = "q" ] || [ "$answer" = "Q" ]; then
          return 1
        fi
        refresh_status
        if [ "$(json_field safariAutomation)" = "granted" ]; then
          pass "Automation access to Safari"
          break
        fi
        printf 'Still not granted.\n'
      done
    fi
  else
    pass "Automation access to Safari already granted"
  fi

  while ! verify_safari_javascript; do
    printf '%s\n' "Safari still rejects JavaScript from Apple Events (${safari_result})."
    printf '%s\n' "Enable Safari > Settings > Advanced > Show features for web developers, then Develop > Allow JavaScript from Apple Events. Keep a Safari window open."
    printf 'Press Return to re-check, or type q and Return to stop: '
    IFS= read -r answer
    if [ "$answer" = "q" ] || [ "$answer" = "Q" ]; then
      return 1
    fi
  done
  pass "Safari JavaScript from Apple Events"
}

grant_all() {
  printf '%s\n' "This requests missing permissions one at a time for the process context running:"
  printf '  %s\n\n' "$probe"

  grant_boolean \
    accessibility \
    "Accessibility" \
    request-accessibility \
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility' \
    "In Privacy & Security > Accessibility, enable the terminal or A11yProbe shown by macOS." || return 1

  grant_boolean \
    screenRecording \
    "Screen & System Audio Recording" \
    request-screen-recording \
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture' \
    "In Privacy & Security > Screen & System Audio Recording, enable the terminal or A11yProbe shown by macOS." || return 1

  grant_safari_automation || return 1

  printf '\nFinal verification:\n'
  verify_all
}

if [ "$mode" != "--verify" ] && [ "$mode" != "--grant" ]; then
  usage
fi

if [ $# -ne 1 ]; then
  usage
fi

if ! command -v node >/dev/null 2>&1; then
  printf 'FAIL  Node is required to parse A11yProbe status.\n' >&2
  exit 1
fi

validate_timeout "$build_timeout_seconds" PERMISSIONS_BUILD_TIMEOUT_SECONDS
validate_timeout "$probe_timeout_seconds" PERMISSIONS_PROBE_TIMEOUT_SECONDS
validate_timeout "$grant_timeout_seconds" PERMISSIONS_GRANT_TIMEOUT_SECONDS

if [ "$mode" = "--grant" ] && [ ! -t 0 ]; then
  printf 'FAIL  --grant requires an interactive terminal because macOS requires user consent.\n' >&2
  exit 1
fi

build_probe

if [ "$mode" = "--verify" ]; then
  verify_all
else
  grant_all
fi
