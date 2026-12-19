// Site script for one page of sportsbook.draftkings.com: the signed-out
// sportsbook home, https://sportsbook.draftkings.com/ and no other path.
//
// The file is named for exactly that page on purpose. It is the only page
// whose markup has been measured (docs/subjects/draftkings/BARRIERS.md).
// Every other page of the site, signed in or not, is left alone until it
// has been measured too, and a single-page navigation away from "/" ends
// this script and takes its names back. The script runs once in a document:
// coming back to "/" without a reload does not start it again. If the page
// then puts back markup it saved, with this script's names still in it, the
// helper's guard takes those names off as they arrive.
//
// Barrier, measured in Safari 27.2 and Chrome 159 on 2026-12-18 and recorded
// as B1 in that inventory: every odds control is named by its price alone.
// The name carries no team and no market, and the grid exposes no table
// structure that would supply them.
//
// Repair: give each control the reading a data table would give it, row
// header then column header then the control's own visible text. That is all
// this script does. It adds one attribute, aria-label, and takes it back when
// a control stops fitting, the page stops being the signed-out one, or its
// scope ends. It never activates anything.
//
// The selectors below are this site's markup as measured on that date. The
// helper names a control only when its group is exactly rows times columns,
// has its own run of market headings, and the control sits on its team's line
// and under its market's heading on screen; `layout: 'required'` means a page
// with no layout to measure is left alone. On the measured page that holds
// for all 120 controls in 20 groups, each group under three headings of its
// own. A group whose headings are drawn in markup the selector below does not
// match is not named at all: it is never read under the group before it. If
// the markup changes, the helper takes its names back from every group that
// no longer fits and reports how many it skipped.

import { watchGrid } from './lib/grid-context.js';

export default function run(context) {
  watchGrid(context, {
    container: '.cms-market-selector-content',
    // Team links hold a logo image. Other links in the same grid share the
    // class: the "open event" link holds no image, and the "more bets" link
    // holds its own text wrapper.
    rowHeader: {
      selector: '.event-nav-link',
      test: (element) => element.querySelector('img') !== null
        && element.querySelector('.cb-event-link__text') === null,
    },
    columnHeader: { selector: '.cb-market__label--truncate-strings' },
    control: { selector: '.cb-market__button' },
    layout: 'required',
    // The measured page is the signed-out one. Its header shows this log-in
    // control, enabled. A page without it, or with it disabled or not on
    // screen, has not been measured and is left alone.
    active: (document) => {
      const marker = document.getElementById('standardized-header-log-in-button');
      if (marker === null || marker.disabled === true || marker.getAttribute('aria-disabled') === 'true') return false;
      const rect = marker.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    },
  });
}
