---
subject: "draftkings.com, signed-out pages"
status: "in progress: Chrome and Safari measured read-only; keyboard reach and the populated slip not yet measured"
updated: "2026-12-18"
origins_observed:
  - "https://www.draftkings.com"
  - "https://sportsbook.draftkings.com"
raw_evidence: "var/live/draftkings/<browser>/ (gitignored; holds page text)"
page_text_policy: "This file holds counts, roles, and class-based locators only. It quotes no page text."
---

# Barrier inventory: signed-out sportsbook

What a keyboard or VoiceOver user meets, measured through the macOS
accessibility tree from outside the browser. Nothing here was changed,
clicked, or typed on the site. Each row is a measurement, not an opinion; a
row is added only after it has been observed.

## How this was measured

| Item | Chrome | Safari |
|---|---|---|
| Browser | Google Chrome 159.0.8154.112 (Blink) | Safari 27.2 (WebKit) |
| Profile | dedicated throwaway profile | the default profile, verified signed out before anything was stored |
| Accessibility mode | complete mode, requested once through `AXEnhancedUserInterface` | always on |
| Window | visible while captured (see M1) | in the background |
| Probe | `A11yProbe observe`, read-only, pinned to one process, window, and origin | the same |
| Page condition | clear: no challenge, no overlay, signed-out markers present | the same |

The two browsers' captures are separate files and are never pooled. Where the
counts below differ, that difference is the engine, not the page.

## Measurement notes

| ID | Note |
|---|---|
| M1 | The sportsbook page finishes rendering only while its window is visible. Hidden, the capture held 421 nodes and no odds controls; visible, 2,263 nodes. Captures of this subject are taken with the window on screen. |
| M2 | Chrome rebuilds a reduced tree, without press actions, each time the accessibility request is re-sent. The probe asks once and waits for complete mode. An earlier reading of "no press action on any control" was this artifact and is withdrawn. |

## Sportsbook home, `https://sportsbook.draftkings.com/`

| Measure | Chrome | Safari |
|---|---|---|
| Nodes captured | 2,263 | 1,353 |
| Nodes exposing `AXPress` | 837 | 394 |
| Pressable nodes with no accessible name | 444 | 14 |

| ID | Barrier | Locator | WCAG 2.0 | Chrome | Safari |
|---|---|---|---|---|---|
| B1 | Odds controls are named by price alone. The name carries no team, no market, and no line context, and names repeat across the grid. | `.cb-market__button` | 4.1.2, 2.4.6, 1.3.1 | 120 of 120, exposed as `AXCheckBox` / `AXToggleButton` | 120 of 120, exposed as `AXCheckBox` / `AXToggle` |
| B2 | The odds grid has no table structure: no table, row, cell, or header relationship is exposed anywhere on the page, so position gives no context either. | odds grid container | 1.3.1 | 0 table nodes | 0 table nodes |
| B3 | Clickable non-controls: elements that accept a press but have no role and no name. | various | 4.1.2; 2.1.1 pending keyboard measurement | 444 `AXGroup` | 14 `AXGroup` |
| B4 | A stray alert dialog is always in the tree, zero pixels tall, inside the empty bet slip, with two operable buttons. | `.dk-betslip-confirm-clear-all__wrapper` | 4.1.2, 1.3.1 | exposed, as `AXApplicationAlertDialog` | not exposed |
| B5 | The bet slip's header control is named for the kind of widget it is, not for what it does or holds. | `.sportsbook-betslip-accordion__accordion-header` | 2.4.6, 4.1.2 | 1 `AXButton` | 1 `AXButton` |
| B6 | A second family of odds controls is named by price and payout alone. | `.cc-odds-button` | 4.1.2, 2.4.6 | 20 of 20 | 20 of 20 |

B1, B2, B5, and B6 are the page: both engines report them identically. B3 and
B4 are where the engines differ. Blink exposes many more generic containers
as pressable than WebKit does, and only Blink exposes the stray dialog. A
repair for B4 is therefore needed for Chrome users and must be a no-op in
Safari. B4 has a second effect in Chrome: the stray dialog sits inside the
slip header button (B5), so that button's subtree holds a "confirm" dialog's
two buttons (`docs/divergences.md`, D9).

## What the action policy allows on this page

Read offline from the same captures with `A11yProbe judge`, under the
reviewed policy file `rules/subjects/sportsbook.draftkings.com.policy.json`.
The page reads as signed out in both browsers: one enabled control with DOM
id `standardized-header-log-in-button` in the banner landmark, and a banner
that holds only the controls the policy lists.

| Action class | Chrome 159 | Safari 27.2 |
|---|---|---|
| add a selection | the 120 main odds toggles (B1) and nothing else | the same 120 |
| remove a selection | none: no toggle is pressed on a fresh page | none |
| expand or collapse, switch tab, type a stake, close a pop-up | none declared | none declared |

Every other control on the page is refused under every action class. The 20
price controls of the card carousel (B6) are not declared: each sits in a
promotional card, and they are left until the slip has been observed holding
a selection.

## The repair, measured on the page

The site script `userscripts/sportsbook.draftkings.com%2f.js` was run against
the live signed-out page in the development shell on 2026-12-19, read-only:
the page was loaded twice, once with user scripts off and once with them on,
and captured through the accessibility API each time. Nothing was pressed.

| | Script off | Script on |
|---|---|---|
| Main odds toggles (B1) | 120 | 120 |
| Named by price alone | 120 | 0 |
| Named side, market, then the control's own text | 0 | 120 |
| Distinct names | 110 | 120 |
| Names that end with exactly the name the control had before | n/a | 120 of 120 |
| Sides (row headers), each on exactly three controls | n/a | 40 |
| Markets (column headers), each on exactly forty controls | n/a | 3 |
| Events whose six controls read one side three times, the other side three times, and the three markets twice | n/a | 20 of 20 |
| Page condition; signed out | clear; yes | clear; yes |

These counts are for the helper as it was at commit `42550db`. A review
then found two ways it could leave an untrue name: a group whose market
headings the script's selector misses was read under the previous group's
headings, and a name it wrote could come back, stale, with markup the page
had saved after the script ended. Both are fixed in the commit that adds
commit `4a85dff`: a group needs headings of its own, and a guard takes a
returning name off.

The fixed helper was measured on the page the same way, later on
2026-12-19, read-only: 120 toggles, 120 of 120 named in three parts, 120
distinct names, 40 sides on exactly three controls each, 3 markets on
exactly forty each; page clear and signed out. So every one of the 20
groups has a run of headings of its own that the script's selector matches.
The capture is the `02-with-site-script.json` named below; the earlier one
is kept beside it as `02-with-site-script.at-42550db.json`.

A second, narrower review of the fixed helper then failed it again, on two
findings, neither seen on the measured page. The script is therefore not
cleared for use beyond the development builds it was measured in.

- A run of market headings that no group with controls used (an event that
  shows headings and no prices and no recognised team links, or an empty
  section) is still given to the next group if that group's own headings
  are drawn in markup the selector misses. The check that is missing is
  vertical: a heading must sit directly above its group.
- A name the helper wrote is not cleared from a copy inside a shadow tree,
  and the guard does not see one arrive there.

Evidence: `var/live/draftkings/shell/01-before.json` and
`var/live/draftkings/shell/02-with-site-script.json`. This is the WebKit
engine in the shell. B2 (no table structure) is answered by the names, not
by adding structure; B5 and B6 are not repaired yet.

### In installed Safari and Chrome, through the extension

Measured on 2026-12-19 with the development extension loaded by the owner in
each browser and the build of `4a85dff`. Read-only: the signed-out page was
loaded and captured through the accessibility API; nothing was pressed. The
two browsers are separate measurements and are not pooled.

| | Chrome 159 | Safari 27.2 |
|---|---|---|
| Page condition; signed out; path | clear; yes; `/` | clear; yes; `/` |
| Main odds toggles exposed | 116 | 116 |
| Named side, market, then the control's own text | 116 of 116 | 116 of 116 |
| Distinct names | 116 | 116 |
| Sides (row headers) | 40 | 40 |
| Controls per side | 2 or 3 | 2 or 3 |
| Markets (column headers), controls on each | 3: 36, 40, 40 | 3: 36, 40, 40 |
| Sides whose named controls sit on one line on screen | 40 of 40 | 40 of 40 |
| Markets whose named controls sit at one horizontal position | 3 of 3 | 3 of 3 |

The last two rows check each written name against the frame the browser
reports for its control: every control that carries a side's name is on that
side's line, and every control that carries a market's name is in that
market's column.

Both browsers exposed 116 toggles here, against 120 in the shell ten
minutes earlier and in the captures of 2026-12-18: four sides showed two
toggles, all four gaps in one market. The page's content had changed, the
same way in both browsers. Every exposed toggle was still named, so those
groups still held six elements of the control's class; what the four
unexposed ones are was not determined, because this method reads the
accessibility tree and not the markup.

Evidence: `var/live/draftkings/chrome/05-with-extension.json` and
`var/live/draftkings/safari/05-with-extension.json`; before, without the
extension, `var/live/draftkings/chrome/04-sportsbook-home.json` and
`var/live/draftkings/safari/01-sportsbook-home.json`.

### The slip holding one selection

Captured read-only in each browser on 2026-12-19, after one selection was
added through the accessibility API (`docs/RESULTS.md`, "Live actions on the
signed-out page"). Read so far for one thing only: what the action policy
must declare. The slip then holds one text field, role `AXTextField`, class
`betslip-wager-box__input`, with an id made of that class and a suffix that
changes per load. The captures have not yet been read for barriers.

One candidate barrier came out of the run itself and is not yet explained:
in Safari, 60 presses of Tab did not bring focus to the first odds control;
in Chrome the same step reached it.

## Main site home, `https://www.draftkings.com/`

804 nodes; 217 interactive; 98 without an accessible name.

| ID | Barrier | Role as exposed | Count | WCAG 2.0 | Status |
|---|---|---|---|---|---|
| H1 | Images with no accessible name that also accept a press. | `AXImage` | 52 of 69 | 1.1.1, 4.1.2 | measured |
| H2 | Clickable non-controls with no role and no name. | `AXGroup` with `AXPress` | 37 | 4.1.2 | measured |
| H3 | Links with no accessible name. | `AXLink` | 8 of 96 | 2.4.4, 4.1.2 | measured |
| H4 | No live region on the page. | none | 0 | 4.1.3 does not exist in 2.0; noted for usability | measured |

## Not yet measured

- The main site home page in Safari.
- Keyboard reach and order: which of these controls Tab can reach.
- The bet slip holding a selection: its structure, the stake field's name,
  the remove control's name, and what is announced on add and remove.
- Focus handling when the slip opens or a selection is removed.
