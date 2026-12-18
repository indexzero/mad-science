# Results

Machine-readable and raw run artifacts live under the gitignored `var/`
directory. This file records the evidence required by `docs/PLAN.md`.

## Environment

The successful M0 run on 2026-11-04 established:

- macOS 27.0.1 (26A434)
- Xcode 27.0 (27A266a)
- Safari 27.0.1
- Node v26.12.1
- staged Safari frameworks absent
- XcodeGen 2.46.0 installed from the user-specified template's documented toolchain
- repository-owned AXorcist probe reports Accessibility granted
- repository-owned Peekaboo probe reports Screen & System Audio Recording granted
- Safari allows JavaScript from Apple Events, and macOS Automation permits
  Terminal to send those events to Safari

The initial requirement for separately installed `axorc` and `peekaboo` CLIs
was corrected before M0: preflight builds `A11yProbe` against the pinned Swift
packages, matching the prior Humanish harness architecture. The package-linked
probe built and passed both permission checks. `scripts/permissions.sh
--verify` uses noninteractive CoreGraphics, Accessibility, and Apple Events
preflight APIs. `scripts/permissions.sh --grant` is the sole consent wizard: it
requests only missing permissions, serializes the dialogs, waits for each
result, and ends with the same verification.

## Definition of Done evidence

| Check | Status | Evidence |
|---|---|---|
| M0 preflight | Pass | `var/preflight.txt` |
| B0 app shell | Pending | — |
| B1 user agent | Pending | — |
| B2 TLS/HTTP fingerprint | Pending | — |
| B3 JavaScript surface | Pending | — |
| B4 AX tree parity | Pending | — |
| B5 harness chrome AX audit | Pending | — |
| Core portability and unit tests | Pending | — |
| E1–E4 fixture behavior | Pending | — |
| E5 fail closed | Pending | — |
| E6 no collateral changes | Pending | — |
| E7 fingerprint non-regression | Pending | — |
| Telemetry redaction | Pending | — |
| Full verification | Pending | `var/verify.txt` |

## Dependency pins

| Dependency | Pin | Commit date | Rationale |
|---|---|---|---|
| AXorcist | `6322e77a934e42f95ec912a32bdc9af014b5524e` (`0.2.2`) | 2026-10-10 | Exact release, older than two weeks at implementation time |
| Peekaboo | `260fc35320d6c350af503338b944d68311e2bebb` (`4.9.5`) | 2026-10-16 | Exact release, older than two weeks at implementation time |
| Vanilla Swift template | `b5b8be0` | 2026-11-03 checkout | User-specified project structure and tooling source |
