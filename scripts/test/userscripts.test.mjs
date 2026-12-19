// The site-script helper's own tests live beside it, in userscripts/test/.
// Importing them here makes them part of `node --test scripts/test/`, which
// the static verifier runs, so a change to the helper cannot skip them.

import '../../userscripts/test/grid-context.test.mjs';
