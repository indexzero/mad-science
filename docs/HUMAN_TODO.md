# Human TODO

Nothing here blocks static work.

## Done

- macOS permissions. `./scripts/permissions.sh --verify` exits 0 from
  Terminal.app with Accessibility, Screen & System Audio Recording, Automation
  access to Safari, and Safari JavaScript from Apple Events all granted
  (2026-12-18, `var/g0/permissions-verify.txt`). Run the harness from that
  same Terminal.app context. If the context changes, verify again; use
  `--grant` only when verification reports a missing permission.

## Coming, not yet actionable

These are deliberate actions by the person at the browser. No script performs
them. Exact steps will replace this list when the extensions exist.

1. Enable the development Safari Web Extension in Safari.
2. Load the unpacked development extension in the dedicated Chrome profile.

`scripts/verify.sh --static` is for noninteractive development checks and does
not satisfy the final live verification.
