# Human TODO

No blocking human actions remain. M0 preflight passed from Terminal on
2026-11-04 with Accessibility, Screen & System Audio Recording, and Safari
Apple Events automation all granted.

Full live verification should continue to be launched from that permitted
Terminal context. `scripts/verify.sh --static` exists only for noninteractive
development checks and does not satisfy the final live verification condition.
If the process context changes, run `scripts/permissions.sh --verify`. Use
`scripts/permissions.sh --grant` only when verification reports a missing
permission; it deliberately presents macOS consent UI one item at a time.
