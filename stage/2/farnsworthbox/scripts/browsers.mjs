import { existsSync } from 'node:fs';

// Reuse the local jco-worker-csp experiment's verified Firefox workaround.
// Other machines default to Playwright's bundled browser.
const hasSystemFirefox = process.platform === 'darwin' &&
  existsSync('/Applications/Firefox.app/Contents/MacOS/firefox');
const requested = process.env.PW_FIREFOX_CHANNEL;

export const firefoxChannel = requested === 'bundled'
  ? undefined
  : requested || (hasSystemFirefox ? 'moz-firefox' : undefined);
