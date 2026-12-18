// Test code may name a forbidden thing as data, to prove the product
// refuses it. None of this is a use.
export const rejectedEvents = [{ adapter: 'webdriver' }, { adapter: 'puppeteer' }];
export const rejectedPermissions = ['debugger', 'webRequest', 'declarativeNetRequest', 'proxy'];
export const rejectedHosts = [{ host: '*.sportsbook.example' }, { origin: 'https://*.sportsbook.example' }, '<all_urls>'];
export const rejectedManifest = { content_scripts: [{ world: 'MAIN', matches: ['*://*/*'] }] };
export const bannedSources = ['eval(', 'new Function(', 'XMLHttpRequest.prototype.open = 1'];
// A switch is named bare, or inside a longer string, or as a pattern. Quoted
// on its own with a value it is an argument for a browser, which is a use.
export const bannedSwitches = ['--remote-debugging', '--user-agent', 'http://127.0.0.1:41731/ --remote-debugging-port=9222'];
export const bannedSwitchPattern = /--remote-debugging-(?:port|pipe)=\d+/;
export const remotePage = '<script src="https://cdn.example/library.js"></script>';

export function installDoubles(window) {
  // jsdom has no fetch, so the page under test gets a double.
  window.fetch = async () => new Response('{}');
  Object.defineProperty(window.navigator, 'userAgent', { value: 'Mozilla/5.0 Chrome/159.0.0.0' });
}
