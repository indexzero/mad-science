// Site script for the signed-out sportsbook pages of sportsbook.draftkings.com.
//
// Barrier, measured in Safari 27.2 and Chrome 159 on 2026-12-18 and recorded
// as B1 in docs/subjects/draftkings/BARRIERS.md: every odds control is named
// by its price alone. The name carries no team and no market, and the grid
// exposes no table structure that would supply them.
//
// Repair: give each control the reading a data table would give it, row
// header then column header then the control's own visible text. That is all
// this script does. It adds one attribute, aria-label, and takes it back when
// its scope ends. It never activates anything.
//
// The selectors below are this site's markup as measured on that date. If
// the markup changes, the helper finds groups whose control count is no
// longer rows times columns, leaves them alone, and reports how many.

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
  });
}
