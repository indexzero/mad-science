# Results

Raw run artifacts live under the gitignored `var/` directory. This file
records the durable result for each gate in `docs/PLAN.md`. No row passes on
prose: each needs a command and an evidence path.

## Environment

Recorded 2026-12-18 from the Terminal.app context that runs the harness.

| Item | Value |
|---|---|
| macOS | 27.2.1 (26B131) |
| Xcode | 27.0 (27A266a) |
| XcodeGen | 2.46.0 |
| Node | v26.12.1 |
| npm | 12.2.1 |
| Safari | 27.2 |
| Google Chrome | 159.0.8154.112 |
| Terminal context | Terminal.app (`TERM_PROGRAM=Apple_Terminal 488.9`) |

The first preflight ran on 2026-11-04 against macOS 27.0.1 and Safari 27.0.1.
Its logs are kept in `var/archive/2026-11-04-m0/`.

## Gates

| Gate | Claim | Command | Raw evidence | Status |
|---|---|---|---|---|
| G0 | baseline understood, plan reviewed | `./scripts/verify.sh --static`; `./scripts/permissions.sh --verify` | `var/g0/verify-static.log` (exit 0, 2 tests); `var/g0/permissions-verify.txt` (exit 0); `var/g0/git-status.txt` | Pending plan review |
| G1 | browser foundations accessible; live slip captured read-only | — | — | Pending |
| G2 | core safe and portable | — | — | Pending |
| G3 | three adapters conform; manifests least-privileged | — | — | Pending |
| G4 | pointer, keyboard, and `AXPress` equivalent | — | — | Pending |
| G5 | browser differences accounted for | — | — | Pending |
| G6 | complete | `./scripts/verify.sh` | — | Pending |

## Known defects carried into G1

- `./scripts/verify.sh --static` launches `A11yHarness.app` as the unit-test
  host (`TEST_HOST` is set for both test bundles in the generated project),
  so the static verifier shows a window. The plan requires static
  verification without foreground UI.

## Dependency pins

| Dependency | Pin | Commit date | Rationale |
|---|---|---|---|
| AXorcist | `6322e77a934e42f95ec912a32bdc9af014b5524e` (`0.2.2`) | 2026-10-10 | Exact release, older than two weeks at implementation time |
| Peekaboo | `260fc35320d6c350af503338b944d68311e2bebb` (`4.9.5`) | 2026-10-16 | Exact release, older than two weeks at implementation time |
| Vanilla Swift template | `b5b8be0` | 2026-11-03 checkout | Project structure and tooling source |
