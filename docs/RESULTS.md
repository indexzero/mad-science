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
| G0 | baseline understood | `./scripts/verify.sh --static`; `./scripts/permissions.sh --verify` | `var/g0/verify-static.log` (exit 0); `var/g0/permissions-verify.txt` (exit 0); `var/g0/git-status.txt` | Pass |
| G1 | browser foundations accessible; live slip captured read-only | `xcodebuild test`; `node scripts/shell-audit.mjs`; `node scripts/matrix.mjs --browser shell --variant native --channels capture`; `A11yProbe browsers`; `A11yProbe observe` | `var/p1/swift-test-7.log` (27 shell tests, 51 probe tests, exit 0); `var/g1/shell-audit.json` (six controls and four menu key equivalents pass); `var/matrix/shell/native-captures-latest.json` (the shell launches and loads all five pages); `var/matrix/compare/native-shell-vs-safari/` (equivalent); `var/live/draftkings/chrome/`, `var/live/draftkings/safari/` | In progress: the slip holding a selection is not captured yet |
| G2 | core safe and portable | `pnpm --dir core test`; `pnpm --dir core run check`; two builds | `var/g2/core-test.log` (263 pass; portability ok; identical bundle digest twice) | Tests pass; independent review in progress |
| G3 | three adapters conform; manifests least-privileged | `node --test fixtures/` | `var/g3/fixtures-test.log` (136 pass) | In progress: adapters not yet verified |
| G4 | pointer, keyboard, and `AXPress` equivalent | `node scripts/matrix.mjs --browser <b> --variant <v>` | `var/matrix/chrome/native-latest.json`; `var/matrix/safari/native-latest.json`; `var/matrix/chrome/barrier-latest.json` | In progress: native pages done in both browsers; repaired pages and the live slip are not run yet |
| G5 | browser differences accounted for | `A11yProbe diff --left <capture> --right <capture>` | `docs/divergences.md` (eight measured rows); `var/matrix/compare/native/` (Safari against Chrome, every difference explained) | In progress: repaired pages and the repaired live slip are not compared yet |
| G6 | complete | `./scripts/verify.sh` | — | Pending |

## Fixture action matrix so far

Each cell is one fresh-load trial judged by the rule's declared effect: one
journaled API call and the DOM assertion read through the accessibility
tree. Browsers are reported separately and never pooled.

### Native reference pages

| Fixture | Chrome `AXPress` | Chrome pointer | Chrome Space | Chrome Return | Safari `AXPress` | Safari pointer | Safari Space | Safari Return |
|---|---|---|---|---|---|---|---|---|
| odds cell | pass | pass | pass | pass | pass | pass | pass | pass |
| remove icon | pass | pass | pass | pass | pass | pass | pass | pass |
| promo close | pass | pass | pass | pass | pass | pass | pass | pass |
| market disclosure | pass | pass | pass | pass | divergence D1 | pass | pass | pass |
| slip tab, singles | pass | pass | pass | pass | pass | pass | pass | pass |
| slip tab, parlay | pass | pass | pass | pass | pass | pass | pass | pass |

Chrome 159.0.8154.112: 24 of 24. Safari 27.2: 23 of 24, plus one recorded
engine divergence (`docs/divergences.md` D1): Safari gives a native `summary`
no accessibility action, so that one trial cannot be run through `AXPress`.

### Deliberately broken pages, Chrome

This is the barrier, measured. A control built from a `div` works by pointer
and by `AXPress` and cannot be reached by keyboard at all.

| Fixture | `AXPress` | Pointer | Space | Return |
|---|---|---|---|---|
| odds cell (`div`) | works | works | not reachable | not reachable |
| promo close (`div`, icon only) | works | works | not reachable | not reachable |
| slip tabs (`div`s) | works | works | not reachable | not reachable |
| remove icon (unnamed `button`) | works | works | works | works |
| market disclosure (`button`, no state) | works | works | works | works |
| author-correct | works | works | works | works |

20 of 28 trials produced the declared effect; the 8 that did not are the
keyboard trials on the three `div` controls. The unnamed button and the
stateless disclosure are operable; their barrier is a missing name and a
missing state, which a keyboard user can press but a VoiceOver user cannot
identify.

## Probe findings that changed the harness

| Finding | Consequence |
|---|---|
| Chrome rebuilds a reduced accessibility tree, with no press actions, each time the request for it is re-sent. | The probe asks once and waits for Chrome's complete mode. A reading taken before this fix was withdrawn. |
| Chrome does not reliably attach a new tab's tree, or finish rendering some pages, in a window that is hidden or covered. | A run keeps the browser in front and returns focus when it ends. |
| A site can keep a zero-size dialog in its tree permanently. | A dialog with no size on screen is neither an overlay nor a challenge, and an overlay blocks only what it covers. |
| An icon-only close control has no text to verify. | It may be closed when a rule declares it; a control with text must read as a close control and never as an accept control. |

## Dependency pins

| Dependency | Pin | Commit date | Rationale |
|---|---|---|---|
| AXorcist | `6322e77a934e42f95ec912a32bdc9af014b5524e` (`0.2.2`) | 2026-10-10 | Exact release, older than two weeks at implementation time |
| Peekaboo | `260fc35320d6c350af503338b944d68311e2bebb` (`4.9.5`) | 2026-10-16 | Exact release, older than two weeks at implementation time |
| Vanilla Swift template | `b5b8be0` | 2026-11-03 checkout | Project structure and tooling source |
