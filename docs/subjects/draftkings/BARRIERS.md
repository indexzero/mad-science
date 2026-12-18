---
subject: "draftkings.com, signed-out pages"
status: "in progress: Chrome measured read-only; Safari, keyboard reach, and the populated slip not yet measured"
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

| Item | Value |
|---|---|
| Browser | Google Chrome 159.0.8154.112 (Blink), dedicated throwaway profile, signed out |
| Accessibility mode | Chrome's complete mode, requested once through `AXEnhancedUserInterface` |
| Window | visible while captured (see M1) |
| Probe | `A11yProbe observe`, read-only, pinned to one process, window, and origin |
| Page condition | clear: no challenge, no overlay, signed-out markers present |

## Measurement notes

| ID | Note |
|---|---|
| M1 | The sportsbook page finishes rendering only while its window is visible. Hidden, the capture held 421 nodes and no odds controls; visible, 2,263 nodes. Captures of this subject are taken with the window on screen. |
| M2 | Chrome rebuilds a reduced tree, without press actions, each time the accessibility request is re-sent. The probe asks once and waits for complete mode. An earlier reading of "no press action on any control" was this artifact and is withdrawn. |

## Sportsbook home, `https://sportsbook.draftkings.com/`

2,263 nodes; 837 expose `AXPress`; 444 of those have no accessible name.

| ID | Barrier | Role as exposed | Count | Locator | WCAG 2.0 | Status |
|---|---|---|---|---|---|---|
| B1 | Odds controls are named by price alone. The name carries no team, no market, and no line context, and names repeat across the grid. | `AXCheckBox` / `AXToggleButton` | 120 of 120 | `.cb-market__button` | 4.1.2, 2.4.6, 1.3.1 | measured |
| B2 | The odds grid has no table structure: no table, row, cell, or header relationship is exposed anywhere on the page, so position gives no context either. | none | 0 table nodes | odds grid container | 1.3.1 | measured |
| B3 | Clickable non-controls: elements that accept a press but have no role and no name. | `AXGroup`, some `AXEmptyGroup`, with `AXPress` | 444 unnamed | various | 4.1.2; 2.1.1 pending keyboard measurement | measured |
| B4 | A stray alert dialog is always in the tree, zero pixels tall, inside the empty bet slip, with two operable buttons. | `AXGroup` / `AXApplicationAlertDialog` | 1 | `.dk-betslip-confirm-clear-all__wrapper` | 4.1.2, 1.3.1 | measured |
| B5 | The bet slip's header control is named for the kind of widget it is, not for what it does or holds. | `AXButton` | 1 | `.sportsbook-betslip-accordion__accordion-header` | 2.4.6, 4.1.2 | measured |
| B6 | A second family of odds controls is named by price and payout alone. | `AXCheckBox` / `AXToggleButton` | 20 of 20 | `.cc-odds-button` | 4.1.2, 2.4.6 | measured |

What already works, so a repair must not disturb it: all 140 odds controls
expose a press action and a pressed state; sport tabs are exposed as tab
buttons with a selected state; the page has 9 landmarks, 21 headings, and 4
live regions.

## Main site home, `https://www.draftkings.com/`

804 nodes; 217 interactive; 98 without an accessible name.

| ID | Barrier | Role as exposed | Count | WCAG 2.0 | Status |
|---|---|---|---|---|---|
| H1 | Images with no accessible name that also accept a press. | `AXImage` | 52 of 69 | 1.1.1, 4.1.2 | measured |
| H2 | Clickable non-controls with no role and no name. | `AXGroup` with `AXPress` | 37 | 4.1.2 | measured |
| H3 | Links with no accessible name. | `AXLink` | 8 of 96 | 2.4.4, 4.1.2 | measured |
| H4 | No live region on the page. | none | 0 | 4.1.3 does not exist in 2.0; noted for usability | measured |

## Not yet measured

- Safari/WebKit, for every row above. Blink and WebKit results stay separate.
- Keyboard reach and order: which of these controls Tab can reach.
- The bet slip holding a selection: its structure, the stake field's name,
  the remove control's name, and what is announced on add and remove.
- Focus handling when the slip opens or a selection is removed.
