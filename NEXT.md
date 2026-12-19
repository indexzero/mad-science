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

## Fast follow: finish the first live run

On 2026-12-19 the owner said "run live anyway". In Safari the first live
action worked: AXPress on the first odds toggle added a selection and the
page confirmed it. The guard then stopped the run, correctly: the slip now
showed its stake field, and the policy file declares no text field. The run
never reached the pointer or the keyboard, and Chrome was not run.

- [ ] **A selection is left in the signed-out Safari slip.** The harness
      will not press again while the page is in that condition. Remove it by
      hand, or after the next item.
- [ ] **Declare the stake field, with a review.** The populated slip holds
      one text field, class `betslip-wager-box__input` (its id is that class
      plus a per-load suffix). Adding that class to `textFields` in
      `rules/subjects/sportsbook.draftkings.com.policy.json` lets the page
      read as clear with a selection in the slip; it does not allow typing,
      which also needs `stakeContainers`. This widens what the live guard
      accepts, so it was not done without the owner: the session's
      permission check refused the edit.
- [ ] **The runner cannot finish as written.** `scripts/live-subject.mjs`
      adds, then removes; the remove always meets the populated slip. Once
      the field is declared, also let a run start from a control that is
      already selected, so a stopped run can be cleaned up.
- [ ] **Chrome's fixture record.** The runner refuses Chrome because its
      latest full fixture run is the repaired one, 31 of 32 (the pointer on
      the promo close control, refused as not on target). Resolve that
      refusal or rerun the native pages before a live run in Chrome.
- [ ] **The probe's policy is still unreviewed** since its second rebuild
      (`ebcd1f2`). The review that was stopped should run before more live
      input, split into short, time-limited parts.

