---
updated: "2026-12-19"
branch: a11y-harness
scope: "what comes straight after the current iteration"
---

# Next

## Fast follow: the odds-grid helper's second review

`userscripts/lib/grid-context.js` names each odds control "side, market, own
text". It is measured correct on the real signed-out page in the shell,
Chrome, and Safari (`docs/subjects/draftkings/BARRIERS.md`). A narrow
independent review still failed it on two findings, neither seen on the
measured page. By the owner's decision no further fix round runs in this
iteration; the site script stays in the development builds meanwhile.

- [ ] **Headings must sit directly above their group.** A run of market
      headings that no group with controls used (an event that shows
      headings and no prices and no recognised side links; an empty
      section; hidden side links) is still given to the next group when
      that group's own headings are drawn in markup the selector misses.
      Fix: in `alignment`, require each column header's bottom to be above
      the group's first row header's top by no more than one row header's
      height plus `SLACK`. Check that gap against the stored captures
      first. Add the review's two arrangements as tests.
- [ ] **Shadow trees.** The sweeps and the guard that take a returning name
      off never enter a shadow root. Say so in the helper's header and the
      site script's header; optionally enter open shadow roots.
- [ ] **Label memory.** The bound of 4096 remembered labels is stated only
      in a code comment. Say it in both headers.
- [ ] **Own-write test.** In `watchGrid`, `isOwnWrite` should also require
      the element's tag to be one the helper has named, as `isCopy` does.
- [ ] Then one short, time-limited review of only these changes, and the
      script measured once more on the real page in all three hosts.

## Fast follow: after the first live runs

On 2026-12-19, by the owner's instruction, one selection was added and
removed on the real signed-out page: in Chrome by AXPress, pointer, and
keyboard; in Safari by AXPress and pointer (`docs/RESULTS.md`, "Live actions
on the signed-out page"). What that leaves:

- [ ] **Review the action policy.** It has not been reviewed since its
      second rebuild (`ebcd1f2`), and it changed once more on the owner's
      approval: the stake field's class is declared in `textFields`. Run the
      review in short, time-limited parts.
- [ ] **Safari and the keyboard.** 60 presses of Tab did not reach the first
      odds control, and a Return sent while the control reported focus was
      refused by the probe's target check. Find which of Safari's Tab
      setting, the page's focus order, and the probe's focus check is the
      cause; keep the Tab walk's stops in the run record; then run the
      keyboard step alone.
- [ ] **Read the populated slip for barriers**, in each browser, and add
      them to the inventory. Then declare what the next actions need (stake
      entry, slip tabs, expand and collapse) and run those.
- [ ] **Let a run start from a control that is already selected**, so a
      stopped run can be cleaned up by the harness and not by hand.
- [ ] **One fixture record, two variants.** A repaired-page run replaces the
      native-page record the live runner requires. Decide which the runner
      should require, and resolve Chrome's one refused pointer press on the
      promo close control (repaired pages, 31 of 32).
