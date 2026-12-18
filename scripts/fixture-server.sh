#!/bin/bash
#
# Starts, stops, or reports the local fixture server.
#
#   scripts/fixture-server.sh start|stop|status
#
# The server is `node fixtures/server/server.mjs`, bound to 127.0.0.1:41731.
# Its PID and log live under var/fixture-server/.
#
# start   idempotent: does nothing when the server it started is healthy.
# stop    signals only the PID this script recorded, and only after checking
#         that the PID is still that server. It never kills by name or port.
# status  exit 0 when the server answers GET /__health, 3 when it is stopped.
#
# A11Y_FIXTURE_PORT overrides the port for this script's own tests. The rules
# and the origin allowlist name 41731, so nothing else should set it.

set -u

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)"
host="127.0.0.1"
port="${A11Y_FIXTURE_PORT:-41731}"
start_timeout="${A11Y_FIXTURE_START_TIMEOUT:-15}"
state_dir="$repo_root/var/fixture-server"
pid_file="$state_dir/server.pid"
log_file="$state_dir/server.log"
server_script="$repo_root/fixtures/server/server.mjs"
base_url="http://$host:$port"

usage() {
  printf 'usage: %s start|stop|status\n' "$0" >&2
  exit 64
}

case "$port" in
  ''|*[!0-9]*) printf 'fixture-server: A11Y_FIXTURE_PORT must be a port number\n' >&2; exit 64 ;;
esac

# Prints the PID on line 1 of the pidfile, if it is a number.
recorded_pid() {
  [ -r "$pid_file" ] || return 1
  local pid
  pid="$(sed -n '1p' "$pid_file" | tr -cd '0-9')"
  [ -n "$pid" ] || return 1
  printf '%s\n' "$pid"
}

# Prints the process start time recorded on line 2 of the pidfile.
recorded_start() {
  sed -n '2p' "$pid_file" 2>/dev/null
}

process_start() {
  ps -p "$1" -o lstart= 2>/dev/null | sed 's/^ *//; s/ *$//'
}

is_alive() {
  kill -0 "$1" 2>/dev/null
}

# True when the PID is a node process running this checkout's server script.
runs_our_script() {
  local command
  command="$(ps -ww -p "$1" -o command= 2>/dev/null)" || return 1
  case "$command" in
    *"$server_script"*) return 0 ;;
  esac
  return 1
}

# True when the PID is the very process this script started: same script and
# same start time, so a reused PID is never mistaken for the server.
is_recorded_server() {
  local pid="$1"
  is_alive "$pid" || return 1
  runs_our_script "$pid" || return 1
  [ "$(process_start "$pid")" = "$(recorded_start)" ]
}

# True when GET /__health answers ok for this port.
health_ok() {
  local body
  body="$(curl -fsS --max-time 2 "$base_url/__health" 2>/dev/null)" || return 1
  [[ "$body" =~ \"ok\"[[:space:]]*:[[:space:]]*true ]] || return 1
  [[ "$body" =~ \"port\"[[:space:]]*:[[:space:]]*$port([^0-9]|$) ]]
}

# Prints the PID listening on the port, if any.
listener_pid() {
  local pid
  pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | sed -n '1p')"
  [ -n "$pid" ] || return 1
  printf '%s\n' "$pid"
}

describe_process() {
  ps -ww -p "$1" -o command= 2>/dev/null | cut -c 1-160
}

wait_for_health() {
  local pid="$1" waited=0 limit=$((start_timeout * 5))
  while [ "$waited" -lt "$limit" ]; do
    if ! is_alive "$pid"; then
      return 2
    fi
    if health_ok; then
      return 0
    fi
    sleep 0.2
    waited=$((waited + 1))
  done
  return 1
}

start() {
  local pid listener
  mkdir -p "$state_dir"

  if pid="$(recorded_pid)"; then
    if is_recorded_server "$pid"; then
      if wait_for_health "$pid"; then
        printf 'fixture-server: already running (pid %s) at %s/\n' "$pid" "$base_url"
        return 0
      fi
      printf 'fixture-server: pid %s is the server but %s/__health does not answer; see %s\n' \
        "$pid" "$base_url" "$log_file" >&2
      return 1
    fi
    printf 'fixture-server: removing a stale pidfile (pid %s is not the server)\n' "$pid"
    rm -f "$pid_file"
  fi

  if listener="$(listener_pid)"; then
    if runs_our_script "$listener" && health_ok; then
      printf 'fixture-server: already running at %s/ (pid %s, not started by this script; left as it is)\n' \
        "$base_url" "$listener"
      return 0
    fi
    printf 'fixture-server: %s:%s is in use by pid %s, which is not this fixture server:\n  %s\n' \
      "$host" "$port" "$listener" "$(describe_process "$listener")" >&2
    return 1
  fi

  if [ ! -f "$server_script" ]; then
    printf 'fixture-server: %s is missing\n' "$server_script" >&2
    return 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    printf 'fixture-server: node is not on PATH\n' >&2
    return 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    printf 'fixture-server: curl is not on PATH\n' >&2
    return 1
  fi

  printf '%s starting node %s --port %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$server_script" "$port" >"$log_file"
  nohup node "$server_script" --port "$port" </dev/null >>"$log_file" 2>&1 &
  pid=$!
  disown "$pid" 2>/dev/null || true
  printf '%s\n%s\n' "$pid" "$(process_start "$pid")" >"$pid_file"

  wait_for_health "$pid"
  case $? in
    0)
      printf 'fixture-server: started (pid %s) at %s/\n' "$pid" "$base_url"
      printf 'fixture-server: log %s\n' "${log_file#"$repo_root"/}"
      return 0
      ;;
    2)
      printf 'fixture-server: the server exited before it answered; last log lines:\n' >&2
      tail -n 20 "$log_file" >&2
      rm -f "$pid_file"
      return 1
      ;;
    *)
      printf 'fixture-server: %s/__health did not answer within %ss; stopping pid %s. Last log lines:\n' \
        "$base_url" "$start_timeout" "$pid" >&2
      tail -n 20 "$log_file" >&2
      stop >/dev/null 2>&1
      return 1
      ;;
  esac
}

stop() {
  local pid waited=0 listener
  if ! pid="$(recorded_pid)"; then
    printf 'fixture-server: not running (no recorded pid)\n'
    if listener="$(listener_pid)"; then
      printf 'fixture-server: note: pid %s listens on %s:%s; this script did not start it and will not stop it\n' \
        "$listener" "$host" "$port"
    fi
    return 0
  fi

  if ! is_alive "$pid"; then
    rm -f "$pid_file"
    printf 'fixture-server: not running (removed a stale pidfile for pid %s)\n' "$pid"
    return 0
  fi

  if ! is_recorded_server "$pid"; then
    rm -f "$pid_file"
    printf 'fixture-server: pid %s is no longer the fixture server; not signalling it (removed the stale pidfile)\n' "$pid"
    return 0
  fi

  kill -TERM "$pid" 2>/dev/null
  while is_alive "$pid" && [ "$waited" -lt 50 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  if is_alive "$pid"; then
    # Still the same process: the PID was alive the whole time.
    kill -KILL "$pid" 2>/dev/null
    sleep 0.2
  fi
  if is_alive "$pid"; then
    printf 'fixture-server: pid %s did not exit\n' "$pid" >&2
    return 1
  fi
  rm -f "$pid_file"
  printf 'fixture-server: stopped (pid %s)\n' "$pid"
  return 0
}

status() {
  local pid listener
  if pid="$(recorded_pid)"; then
    if is_recorded_server "$pid"; then
      if health_ok; then
        printf 'fixture-server: running (pid %s) at %s/\n' "$pid" "$base_url"
        return 0
      fi
      printf 'fixture-server: pid %s is the server but %s/__health does not answer\n' "$pid" "$base_url" >&2
      return 1
    fi
    printf 'fixture-server: stopped (stale pidfile for pid %s)\n' "$pid"
    return 3
  fi
  if listener="$(listener_pid)" && runs_our_script "$listener" && health_ok; then
    printf 'fixture-server: running at %s/ (pid %s, not started by this script)\n' "$base_url" "$listener"
    return 0
  fi
  printf 'fixture-server: stopped\n'
  return 3
}

[ $# -eq 1 ] || usage
case "$1" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) usage ;;
esac
exit $?
