#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 --verify|--grant [debug|installed] [--input-monitoring]"
}

mode="${1:-}"
case "$mode" in
  --verify|--grant) shift ;;
  --help|-h) usage; exit 0 ;;
  *) usage >&2; exit 64 ;;
esac

target=debug
case "${1:-}" in
  debug|installed) target="$1"; shift ;;
esac
permission=accessibility
label=Accessibility
pane=Privacy_Accessibility
if [[ "${1:-}" == --input-monitoring ]]; then
  shift
  permission=input-monitoring
  label="Input Monitoring"
  pane=Privacy_ListenEvent
fi
if [[ $# -ne 0 ]]; then usage >&2; exit 64; fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ "$target" == debug ]]; then
  swift build -c debug --product curtain
  echo "Debug Curtain handles input in its own windows. You can run .build/debug/curtain without privacy grants."
  exit 0
fi
binary="$HOME/Library/Application Support/family.curtain/bin/curtain"
if [[ ! -e "$binary" && ! -L "$binary" ]]; then
  if [[ "$mode" == --verify ]]; then
    echo "Curtain is not installed at $binary. Run ./scripts/permissions.sh --grant installed to prepare it." >&2
    exit 1
  fi
  echo "Preparing the release executable for permission setup at $binary"
  swift build -c release --product curtain
  release_dir="$(swift build -c release --show-bin-path)"
  mkdir -p "$(dirname "$binary")"
  install -C -m 755 "$release_dir/curtain" "$binary"
fi
if [[ ! -f "$binary" || ! -x "$binary" ]]; then
  echo "Expected an executable file at $binary" >&2
  exit 1
fi

# Older installed builds ignore arguments and would start the curtain.
probe=--check-curtain-permission
if ! LC_ALL=C grep -aFq -- "$probe" "$binary"; then
  echo "Rebuild and reinstall Curtain to enable permission checks for $binary" >&2
  exit 1
fi

echo "Checking $label for $binary"
opened=0
until "$binary" "$probe" "$permission"; do
  status=$?
  if [[ "$status" -ne 77 ]]; then
    echo "Permission check failed (exit $status)." >&2
    exit "$status"
  fi
  echo "$label access is missing in this launch context." >&2
  if [[ "$mode" == --verify ]]; then
    echo "Run this command again with --grant to open System Settings." >&2
    exit 77
  fi
  if [[ "$opened" -eq 0 ]]; then
    printf 'In Privacy & Security > %s, click +, press Command-Shift-G, and enter:\n%s\n' "$label" "$binary"
    echo "Select curtain and enable its switch."
    open "x-apple.systempreferences:com.apple.preference.security?$pane"
    opened=1
  fi
  printf 'Press Return to verify again, or q then Return to stop: '
  IFS= read -r reply || exit 77
  case "$reply" in q|Q) exit 77 ;; esac
done
echo "PASS  $label is granted in this launch context."
