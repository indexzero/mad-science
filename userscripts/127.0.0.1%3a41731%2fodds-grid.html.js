// Site script for the odds-grid fixture, named for where it runs:
// http://127.0.0.1:41731/odds-grid.html
//
// The fixture reproduces, with invented teams and its own class names, the
// barrier measured on a live sportsbook: price controls named by price alone
// in a grid with no table structure. This script repairs it with the same
// shared helper the live site's script uses, so the helper is proven here
// before it runs anywhere else.

import { watchGrid } from './lib/grid-context.js';

export default function run(context) {
  watchGrid(context, {
    container: '.board',
    // A side link holds a crest. The "match page" links share its class and
    // hold none.
    rowHeader: { selector: '.board-link', test: (element) => element.querySelector('.crest') !== null },
    columnHeader: { selector: '.board-col' },
    control: { selector: '.price-toggle' },
  });
}
