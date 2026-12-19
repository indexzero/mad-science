#!/bin/bash
# Live verification: every check that needs a real browser on this machine.
#
#   bash scripts/live.sh                  every step
#   bash scripts/live.sh --only a,b       only the named steps
#   bash scripts/live.sh --list           the step names, and nothing else
#
# scripts/verify.sh runs this last, after the permission preflight and the
# static checks have passed. It can also be run by itself from the permitted
# Terminal context.
#
# What it does to this machine. It opens Safari, a dedicated Chrome profile,
# and the development shell on loopback fixture pages only. For the pointer
# and keyboard trials it brings one browser to the front, sends trusted
# pointer and key events to one pinned window, and gives focus back. Hold
# Control+Option+Command, or create var/probe-state/STOP, to stop it.
#
# What it does not do. It does not load a browser extension: that is a
# person's click (docs/HUMAN_TODO.md), and a step that needs the extension
# fails with that pointer when the extension is not there. It does not
# contact the live subject: for that it only checks that each browser's
# recorded evidence exists (the last step).
#
# Safari and Chrome are separate steps with separate reports and are never
# pooled. A failed step does not stop the later ones. Exit status: 0 every
# step passed, 1 at least one failed, 64 usage error.

set -u

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root" || exit 1

out="var/verify/live"
step_timeout="${A11Y_LIVE_STEP_TIMEOUT:-900}"

# name | what it shows | command
steps=(
  "shell-audit|the shell's own controls are named, operable, and reachable by key|node scripts/shell-audit.mjs"
  "shell-native|the shell operates the native pages through AXPress|node scripts/matrix.mjs --browser shell --variant native --channels ax-press"
  "shell-repaired|the shell operates the repaired pages through AXPress|node scripts/matrix.mjs --browser shell --variant repaired --channels ax-press"
  "shell-checks-repaired|names, states, errors, modals, and live regions on the repaired pages in the shell|node scripts/matrix.mjs --browser shell --variant repaired --channels checks"
  "chrome-native|Chrome: pointer, keyboard, and AXPress agree on the native pages|node scripts/matrix.mjs --browser chrome --variant native"
  "safari-native|Safari: pointer, keyboard, and AXPress agree on the native pages|node scripts/matrix.mjs --browser safari --variant native"
  "chrome-checks-native|Chrome: names, states, errors, modals, and live regions on the native pages|node scripts/matrix.mjs --browser chrome --variant native --channels checks"
  "safari-checks-native|Safari: names, states, errors, modals, and live regions on the native pages|node scripts/matrix.mjs --browser safari --variant native --channels checks"
  "chrome-guards|Chrome: a wrong target is refused and nothing happens|node scripts/matrix.mjs --browser chrome --variant native --channels guards"
  "safari-guards|Safari: a wrong target is refused and nothing happens|node scripts/matrix.mjs --browser safari --variant native --channels guards"
  "chrome-repaired|Chrome, through the extension: pointer, keyboard, and AXPress agree on the repaired pages|node scripts/matrix.mjs --browser chrome --variant repaired"
  "safari-repaired|Safari, through the extension: pointer, keyboard, and AXPress agree on the repaired pages|node scripts/matrix.mjs --browser safari --variant repaired"
  "chrome-checks-repaired|Chrome, through the extension: names, states, errors, modals, and live regions|node scripts/matrix.mjs --browser chrome --variant repaired --channels checks"
  "safari-checks-repaired|Safari, through the extension: names, states, errors, modals, and live regions|node scripts/matrix.mjs --browser safari --variant repaired --channels checks"
  "subject-evidence|the live subject's recorded evidence exists for each browser|node scripts/subject-evidence.mjs"
)

usage() {
  printf 'usage: bash scripts/live.sh [--only <step>[,<step>...]] [--list]\n' >&2
  exit 64
}

only=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --list)
      for entry in "${steps[@]}"; do printf '%s\n' "${entry%%|*}"; done
      exit 0
      ;;
    --only)
      [ "$#" -ge 2 ] || usage
      only="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done

case "$step_timeout" in
  ''|*[!0-9]*|0) printf 'A11Y_LIVE_STEP_TIMEOUT must be a whole number of seconds above zero\n' >&2; exit 64 ;;
esac

if [ -n "$only" ]; then
  for wanted in $(printf '%s' "$only" | tr ',' ' '); do
    known=false
    for entry in "${steps[@]}"; do
      [ "${entry%%|*}" = "$wanted" ] && known=true
    done
    if [ "$known" = false ]; then
      printf 'unknown step: %s (see --list)\n' "$wanted" >&2
      exit 64
    fi
  done
fi

selected() {
  [ -z "$only" ] && return 0
  case ",$only," in *",$1,"*) return 0 ;; esac
  return 1
}

mkdir -p "$out"

# Nothing can be measured in a browser while the screen is locked: no
# application opens a window, and no input reaches one. Say so, instead of
# fifteen steps that each fail for a reason that hides this one.
if ioreg -n Root -d1 2>/dev/null | grep -q '"IOConsoleLocked" = Yes'; then
  printf 'FAIL  the screen is locked. Live verification needs an unlocked session with the display on.
' >&2
  printf '      Unlock the Mac and run this again. See docs/HUMAN_TODO.md.
' >&2
  exit 1
fi

probe="var/DerivedData/Build/Products/Debug/A11yProbe"
if [ ! -x "$probe" ]; then
  printf 'FAIL  the probe is not built: %s\n      Build it: ./scripts/run.sh --no-launch\n' "$probe" >&2
  exit 1
fi

names=()
statuses=()
logs=()
failed=0
number=0
for entry in "${steps[@]}"; do
  name="${entry%%|*}"
  rest="${entry#*|}"
  claim="${rest%%|*}"
  command="${rest#*|}"
  number=$((number + 1))
  selected "$name" || continue
  log="$out/$(printf '%02d' "$number")-$name.log"
  printf '\n==> [L%02d] %s: %s\n    %s\n' "$number" "$name" "$claim" "$command"
  # shellcheck disable=SC2086  # the command is a fixed word list from the table above
  node scripts/lib/with-timeout.mjs "$step_timeout" -- $command >"$log" 2>&1
  status=$?
  tail -n 6 "$log" | sed 's/^/    /'
  names+=("$name")
  logs+=("$log")
  if [ "$status" -eq 0 ]; then
    statuses+=("PASS")
  else
    statuses+=("FAIL")
    failed=$((failed + 1))
    [ "$status" -eq 124 ] && printf '    <== timed out after %s seconds\n' "$step_timeout"
  fi
done

{
  printf '%-24s  %-6s  %s\n' STEP STATUS LOG
  for index in "${!names[@]}"; do
    printf '%-24s  %-6s  %s\n' "${names[$index]}" "${statuses[$index]}" "${logs[$index]}"
  done
} >"$out/summary.txt"

printf '\n'
cat "$out/summary.txt"
printf '\n%d step(s) ran, %d failed. Summary: %s/summary.txt\n' "${#names[@]}" "$failed" "$out"
if [ -n "$only" ]; then
  printf 'This was a partial run (--only %s). The steps not named did not run and are not verified.\n' "$only"
fi
if [ "$failed" -ne 0 ]; then
  printf 'Live verification FAILED.\n'
  exit 1
fi
if [ -n "$only" ]; then
  printf 'The named live steps passed.\n'
else
  printf 'Live verification passed.\n'
fi
