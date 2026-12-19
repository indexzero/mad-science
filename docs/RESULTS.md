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
| G1 | browser foundations accessible; live slip captured read-only | `xcodebuild test`; `node scripts/shell-audit.mjs`; `node scripts/matrix.mjs --browser shell --variant native --channels capture`; `A11yProbe browsers`; `A11yProbe observe` | `var/verify/17-xcodebuild-test.log` (32 shell tests, 104 probe tests, exit 0); `var/g1/shell-audit.json` (six controls and four menu key equivalents pass); `var/matrix/shell/native-captures-latest.json` (the shell launches and loads all five pages); `var/matrix/compare/native-shell-vs-safari/` (equivalent); `var/live/draftkings/chrome/`, `var/live/draftkings/safari/` | In progress: the slip holding a selection is not captured yet |
| G2 | core safe and portable | `pnpm --dir core test`; `pnpm --dir core run check`; two builds | `var/verify/02-core-test.log` (418 pass; portability ok; identical bundle digest twice) | Tests pass. Not passed. The first independent review failed it: nine major findings in the core and four blockers in the probe's action policy. The policy was rebuilt and a second, fresh review failed it again (below). The core was fixed, reviewed again by a fresh reviewer, and failed again on one blocker (a stale price left in a name by the site-script helper) and five majors; those are fixed too, and a third and last fresh review of the core is next. The policy's second round of fixes is in and waits for browser measurements before its last review. No live input is allowed until a review passes |
| G3 | three adapters conform; manifests least-privileged | `./scripts/verify.sh --static` | `var/verify/summary.txt` (17 of 17 steps): core 418, fixtures 136, scripts 336, adapters 418, Safari packaging 459, Swift 136 | In progress: both extensions build and pass their static checks, and the conformance suite runs every fixture page through both builds and the shell's host form with the same events and DOM. Neither extension has been loaded in a browser yet |
| G4 | pointer, keyboard, and `AXPress` equivalent | `node scripts/matrix.mjs --browser <b> --variant <v>` | `var/matrix/chrome/native-latest.json`; `var/matrix/safari/native-latest.json`; `var/matrix/chrome/barrier-latest.json` | In progress: native and broken pages done in both browsers; repaired pages and the live slip are not run yet |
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

Chrome 159: 28 of 28 with the odds grid's table page included. Safari 27.2:
27 of 28, plus one recorded engine divergence (`docs/divergences.md` D1):
Safari gives a native `summary` no accessibility action, so that one trial
cannot be run through `AXPress`. These are the runs of 2026-12-19 with the
probe as fixed after the second review, pointer hit test included
(`var/matrix/chrome/native-latest.json`,
`var/matrix/safari/native-latest.json`); each wrote that browser's parity
record in the new format.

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

### Deliberately broken pages, Safari

The same pages in Safari 27.2 fail differently. WebKit does not make a
clickable `div` a node at all, so through the accessibility tree there is no
element to press, click, or focus (`docs/divergences.md`, D10).

| Fixture | `AXPress` | Pointer | Space | Return |
|---|---|---|---|---|
| odds cell (`div`) | no element | no element | no element | no element |
| promo close (`div`, icon only) | no element | no element | no element | no element |
| slip tabs (`div`s) | no element | no element | no element | no element |
| remove icon (unnamed `button`) | works | works | works | works |
| market disclosure (`button`, no state) | works | works | works | works |
| author-correct | works | works | works | works |

16 of 32 trials produced the declared effect, counting the four odds-grid
trials below (`var/matrix/safari/barrier-latest.json`). "No element" means
the probe found nothing with that identity in Safari's tree. The odds cell
and the tabs still show their text, as loose pressable text; the icon-only
close control shows nothing (`var/matrix/safari/captures/barrier/`).

### The odds grid, broken page, both browsers

Fixture 12 is the barrier measured on the live sportsbook, rebuilt with
invented teams: twelve price toggles named by price alone. They are real
buttons, so every channel operates them. What is missing is the name.

| Browser | `AXPress` | Pointer | Space | Return |
|---|---|---|---|---|
| Chrome 159 | works | works | works | works |
| Safari 27.2 | works | works | works | works |

Evidence: `var/matrix/chrome/barrier-latest.json`,
`var/matrix/safari/barrier-latest.json`, run with
`--fixtures fixture-odds-grid`. The table-based reference page for this
fixture is not measured yet (see the table finding below).

### Repaired pages through the extension, each browser

Run on 2026-12-19 after the owner loaded the development extension in each
browser. The matrix first confirms the extension's `ready` event and that
its build equals the one on disk (`var/matrix/<browser>/handshake.json`,
coreHash `9d053d8c1672…`, rulesHash `393260af4afa…`).

| | Chrome 159 | Safari 27.2 |
|---|---|---|
| Trials that produced the declared effect (AXPress, pointer, Space, Return) | 31 of 32 | 32 of 32 |
| Accessibility-tree checks on repaired pages | 75 of 75 | 75 of 75 |

The one Chrome trial that did not pass is the pointer on the promo
overlay's close control: the probe refused it as `pointer-not-on-target`,
because the element under the pointer was not the control it had judged.
The same control passes by AXPress and by both keys in Chrome, and by all
four channels in Safari. Whether the close control is partly covered in
Chrome or the hit test lands on its glyph is not yet determined.

Reports: `var/matrix/chrome/repaired-2026-12-19T05-35-26-046Z.json`,
`var/matrix/chrome/checks-repaired-2026-12-19T05-36-22-357Z.json`,
`var/matrix/safari/repaired-2026-12-19T05-37-39-530Z.json`,
`var/matrix/safari/checks-repaired-2026-12-19T05-38-13-446Z.json`.

## Accessibility-tree checks

`node scripts/matrix.mjs --browser <b> --variant native|repaired --channels
checks` reads each fixture page's tree and checks what the action matrix
does not: that a control is named and reports its state, that a validation
error is tied to its field and announced, that a modal takes focus and gives
it back, that a region which changes by itself is live, and that a page no
rule targets is left as it was. The scenarios are in
`scripts/lib/ax-checks.mjs`.

Native reference pages, with the probe as fixed after the second review
(2026-12-19):

| Scenario | Chrome 159 | Safari 27.2 |
|---|---|---|
| odds cell: role, name, press action | 4 of 4 | 4 of 4 |
| remove icon: name of an icon-only control | 4 of 4 | 4 of 4 |
| stake field: programmatic label | 3 of 3 | 3 of 3 |
| stake error: invalid state, error exposed, described, announced, focus | 11 of 11 | 11 of 11 |
| promo overlay: named dialog, focus in, page inert, close, focus back | 12 of 12 | 11 of 12 |
| live odds: polite live region before and after a change | 4 of 4 | 4 of 4 |
| market disclosure: collapsed, operable, expanded, content exposed | 5 of 5 | 5 of 5 |
| slip tabs: which one is chosen, before and after | 4 of 4 | 4 of 4 |
| odds grid: twelve controls, in a table, operable, price follows | 6 of 6 | 6 of 6 |
| Total | 53 of 53 | 52 of 53 |

Evidence: `var/matrix/chrome/checks-native-latest.json`,
`var/matrix/safari/checks-native-latest.json`. The one miss, in Safari, is
divergence D12: after the native dialog that opened by itself is closed, no
element reports focus. Two earlier misses are gone because the probe now
reads a description from `AXCustomContent` and no longer walks a table's
cells twice.

Repaired pages in the development shell, the same core and rules injected
through the named content world (2026-12-19):

| | WKWebView shell |
|---|---|
| Action matrix through `AXPress`, eight fixtures including the odds grid | 8 of 8 (`var/matrix/shell/repaired-latest.json`) |
| Accessibility-tree checks, twelve scenarios including the three pages that must stay unchanged | 75 of 75 (`var/matrix/shell/checks-repaired-latest.json`) |

The first run of those checks was 61 of 67 and found a real defect in the
fixture rule pack: the repaired stake field had no description in WebKit,
because the rules described the field by an element that another rule made an
alert (divergence D11). The rule now points at the text inside the alert.
The other misses were two faults in the checks themselves, corrected: the
"unmatched" page is a correct page and is now checked as one, and the shell
cannot be clicked through its SwiftUI container, so its checks act through
`AXPress`.

The repaired pages have not been checked in Safari or Chrome yet: that needs
the extension loaded in each.

The live subject's site script was also run in the shell against the real
signed-out page, read-only: with it on, all 120 main odds toggles are named
side, market, and price, where before all 120 were named by price alone
(`docs/subjects/draftkings/BARRIERS.md`, "The repair, measured on the
page"; `var/live/draftkings/shell/`).

## Target guards

`node scripts/matrix.mjs --browser <b> --channels guards` sets up each way a
target can be wrong, asks the probe to act, and passes only if the probe
refuses for the expected reason and the fixture server's journal shows that
nothing happened. A first case, the declared page in front, must act exactly
once, so a probe that refused everything would fail.

| Situation | Commands tried | Chrome 159 | Safari 27.2 |
|---|---|---|---|
| The declared page, in front | click | acts once | acts once |
| Another page of the same origin is showing (a new tab in Chrome, a navigation in Safari) | press, click, key | refused, `off-path` | refused, `off-path` |
| No action class is declared | press | refused, `no-action-class` | refused, `no-action-class` |
| The pop-up's claim control, under three action classes | press | refused, `refused-control` | refused, `refused-control` |
| The emergency stop is set | press, click | refused, `stopped` | refused, `stopped` |
| The browser is not in front | click, key | refused, `not-frontmost` | refused, `not-frontmost` |
| A page on an origin the run did not name | press, click | refused: no pinned target | refused: no pinned target |

15 of 15 in each browser (`var/matrix/chrome/guards-latest.json`,
`var/matrix/safari/guards-latest.json`). A process or window that goes away,
and a system dialog in front, are covered by unit tests only
(`probe/Tests/LivePolicyTests.swift`).

## The action policy, read against the live page

`A11yProbe judge --capture <file>` runs the action policy over a saved
capture and prints counts only. On the signed-out captures of
`https://sportsbook.draftkings.com` taken on 2026-12-18, with the probe and
the policy file as committed after the second round of fixes:

| | Chrome 159 | Safari 27.2 |
|---|---|---|
| Page condition | clear | clear |
| Signed out, by the declared marker and banner | yes | yes |
| Controls judged | 837 | 410 |
| Allowed for `add-selection` | 120 (the main odds toggles) | 120 (the main odds toggles) |
| Allowed for any other action class | 0 | 0 |

Evidence: `var/policy/judge2-chrome-04-sportsbook-home.json`,
`var/policy/judge2-safari-01-sportsbook-home.json`. The second family of 20
price controls, in the promotional card carousel, and the slip header are no
longer declared: neither is needed to add one selection, look at the slip,
and remove it. No live action has been taken, and the probe refuses all live
input until the fixture matrices have been run again with it.

## Live actions on the signed-out page

2026-12-19, the signed-out page at `/`, the development extension on in
each browser. Run by the owner's instruction although no review has cleared
the action policy since its second rebuild. Each browser is its own
measurement; nothing is pooled. One control was used throughout: the first
odds toggle of the declared class.

| | Chrome 159 | Safari 27.2 |
|---|---|---|
| Observe before | live, `/`, clear, signed out | live, `/`, clear, signed out |
| Controls allowed for add-selection | 120 | 110 |
| AXPress: add, then remove | effect observed, effect observed | effect observed, effect observed |
| Pointer: add, then remove | effect observed, effect observed | effect observed, effect observed |
| Keyboard, Tab to the control then Return: add, then remove | effect observed, effect observed | not done: see below |
| Slip holding one selection, captured read-only | stored; clear; signed out | stored; clear; signed out |
| Run complete, `evidence.json` written | yes | no |
| Selection left in the slip at the end | none | none |

What happened in order.

1. Safari, first run. AXPress added the selection (effect observed). The
   slip then showed its stake field, the policy file declared no text
   field, the page read `unexpected` (`undeclared-text-field`), and the
   probe sent nothing more. That stop is the policy working. One selection
   was left in the slip.
2. The owner approved declaring that one field. `textFields` in
   `rules/subjects/sportsbook.draftkings.com.policy.json` now holds the
   class `betslip-wager-box__input`. It is declared as present only: with
   no stake container declared, nothing may be typed into it. The test that
   pins the committed policy pins this value. When the page was next read,
   no odds toggle was selected; the harness had not removed the selection.
3. Safari, second run. AXPress and the pointer each added and removed the
   selection. The keyboard step did not reach the control: 60 presses of
   Tab did not land on it, so no key was sent to it and the run stopped.
4. Safari, afterwards. A Tab walk alone reported the control already
   focused. A Return for add-selection was then refused by the probe's own
   target check and not sent; the control stayed unselected. The cause is
   not determined: Safari's Tab setting, the page's focus order, and the
   probe's focus check are all candidates.
5. Chrome. Its native fixture pages were run again first (28 of 28), since
   the runner requires a passing fixture record and the repaired run of 31
   of 32 had replaced it. The live run then completed on all three channels.

Stored under the ignored `var/`: `var/live/draftkings/chrome/evidence.json`
with the captures it names; `var/live/draftkings/safari/populated-slip.json`
and the `run-*.json` records beside it.

## The second review of the action policy

A fresh reviewer reran every input of the first review against the rebuilt
policy. All are closed. It then failed the policy on inputs of its own
(4 blockers, 11 majors), which come down to two things:

- **On a live site the probe treated what it did not recognise as harmless.**
  A bot check, a rate limit, a geo block, or a log-in form was seen only when
  it was a dialog, with a size, in one of the listed wordings. As a plain
  group, an alert, a frame, a dialog in other words, or a dialog whose own
  box has no height, it read as a clear page or as a pop-up the probe may
  close. The same lists misread ordinary sales and cookie pop-ups as blocks
  (a headline that says "deposit", a privacy notice that says
  "geolocation").
- **The pointer click never checked what was under the pointer.** A cookie
  bar's accept button lying over an odds control would have taken the click.

The remedy reverses the default: on a live site anything the reviewed page
did not have stops the action, a pop-up may be closed only when the site's
reviewed policy file names it and its close control, and a click is preceded
by a hit test at the point. All 21 findings have a fix and a test that fails
without it (probe tests 104, 77 before), and every decision now runs through
one entry point that is tested as values. What only a browser can show has
not been measured yet: the hit test, the marking of unread parts of the
tree, and the read-back of each action's effect. A third and last fresh
review follows those measurements. What the second review confirmed held:
the place-bet and log-in controls are refused under every class and command.
No live input has occurred.

## Probe findings that changed the harness

| Finding | Consequence |
|---|---|
| Chrome rebuilds a reduced accessibility tree, with no press actions, each time the request for it is re-sent. | The probe asks once and waits for Chrome's complete mode. A reading taken before this fix was withdrawn. |
| Chrome does not reliably attach a new tab's tree, or finish rendering some pages, in a window that is hidden or covered. | A run keeps the browser in front and returns focus when it ends. |
| A site can keep a zero-size dialog in its tree permanently. | A dialog with no size on screen is neither an overlay nor a challenge, and an overlay blocks only what it covers. |
| An icon-only close control has no text to verify, and a first rule that allowed any textless control was shown by review to allow a tick, an arrow, an unnamed link, and a consent checkbox. | A close control is named as one: a close glyph, or a close or decline phrase followed only by words such as "dialog" or "offer". One with no text qualifies only when it is a button or a pressable group or image, icon-sized, and the only textless control in a visible overlay. |
| A deny list cannot be complete. Review found forty control names it missed. | Every action class is identified positively: the control's DOM class must be one the site's reviewed policy file declares for that class, and its state must fit (a price and an unpressed toggle to add, a pressed toggle to remove). The deny list stays as a second line. |
| A dialog that asks for a log-in, an age, a location, or a payment was classed as an overlay with a close control. | Such a dialog is a gate. The run stops and the dialog is left for a person. A sales pop-up whose small print mentions a state or a deposit is still a sales pop-up. |
| In Chrome the bet-slip header button's subtree contains the site's permanent, zero-height confirm dialog, so the button's text reads as a consequential control. Safari does not expose that dialog. | The policy refuses the slip header in Chrome and allows it in Safari. The slip is expanded when the page loads, so nothing planned depends on it. |
| Both browsers list every cell of an HTML table two or three times in the accessibility tree: under its row, under its column, and under the header group. | A control inside a table matches twice, and the probe refuses to guess. The capture walk must not descend into columns or the header group. Not fixed yet. |
| Both browsers expose `aria-describedby` through `AXCustomContent`, not `AXHelp`. | The probe reads no description from either. It must decode `AXCustomContent`. Not fixed yet. |
| Return in a text field submits the form around it. The probe's `key` command would have sent Return to a stake field under the stake-entry class. Found by reading the code; nothing was sent. | On a live site no key is sent to a text field: a stake is typed and left. Not fixed yet; live input is held. |

## Dependency pins

| Dependency | Pin | Commit date | Rationale |
|---|---|---|---|
| AXorcist | `6322e77a934e42f95ec912a32bdc9af014b5524e` (`0.2.2`) | 2026-10-10 | Exact release, older than two weeks at implementation time |
| Peekaboo | `260fc35320d6c350af503338b944d68311e2bebb` (`4.9.5`) | 2026-10-16 | Exact release, older than two weeks at implementation time |
| Vanilla Swift template | `b5b8be0` | 2026-11-03 checkout | Project structure and tooling source |
