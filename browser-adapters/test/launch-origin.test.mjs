// chrome/launch.sh is never run by a test: it starts a browser. Its origin
// check lives in chrome/check-origin.mjs and is tested here, its profile-lock
// check lives in chrome/profile-lock.sh and is tested in
// profile-lock.test.mjs, and the script itself is syntax-checked and read as
// text.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { promisify } from 'node:util';

import { checkLaunchUrl, readAllowlistOrigins } from '../chrome/check-origin.mjs';
import { ADAPTERS_DIR, RULES_DIR, readJson, scratch } from './helpers/inputs.mjs';

const run = promisify(execFile);
const LAUNCH = path.join(ADAPTERS_DIR, 'chrome', 'launch.sh');
const CHECK = path.join(ADAPTERS_DIR, 'chrome', 'check-origin.mjs');
const ORIGINS = ['http://127.0.0.1:41731', 'https://sportsbook.example'];

describe('checkLaunchUrl', () => {
  test('allows a URL whose origin is on the allowlist, and returns it normalized', () => {
    assert.deepEqual(checkLaunchUrl('http://127.0.0.1:41731/odds-cell.html', ORIGINS), {
      ok: true,
      url: 'http://127.0.0.1:41731/odds-cell.html',
      origin: 'http://127.0.0.1:41731',
    });
    assert.equal(checkLaunchUrl('http://127.0.0.1:41731', ORIGINS).url, 'http://127.0.0.1:41731/');
    assert.equal(checkLaunchUrl('HTTP://127.0.0.1:41731/a/../odds-cell.html', ORIGINS).url, 'http://127.0.0.1:41731/odds-cell.html');
    assert.equal(checkLaunchUrl('https://sportsbook.example/event/1?tab=slip#top', ORIGINS).origin, 'https://sportsbook.example');
    assert.equal(checkLaunchUrl('https://sportsbook.example:443/', ORIGINS).ok, true);
  });

  const refused = [
    ['a different port', 'http://127.0.0.1:41732/odds-cell.html', /not in rules\/allowlist\.json/],
    ['the default port', 'http://127.0.0.1/odds-cell.html', /not in rules\/allowlist\.json/],
    ['a different scheme', 'https://127.0.0.1:41731/odds-cell.html', /not in rules\/allowlist\.json/],
    ['localhost when only 127.0.0.1 is listed', 'http://localhost:41731/odds-cell.html', /not in rules\/allowlist\.json/],
    ['a lookalike host that starts with the allowed one', 'http://127.0.0.1.evil.example:41731/', /not in rules\/allowlist\.json/],
    ['a lookalike host that ends with the allowed one', 'https://evil-sportsbook.example/', /not in rules\/allowlist\.json/],
    ['a subdomain of an allowed host', 'https://www.sportsbook.example/', /not in rules\/allowlist\.json/],
    ['the allowed origin used as user-info', 'http://127.0.0.1:41731@evil.example/', /user-info/],
    ['user-info on an allowed origin', 'http://owner:secret@127.0.0.1:41731/', /user-info/],
    ['the allowed origin inside a path', 'https://evil.example/http://127.0.0.1:41731/', /not in rules\/allowlist\.json/],
    ['the allowed origin inside a query', 'https://evil.example/?next=http://127.0.0.1:41731/', /not in rules\/allowlist\.json/],
    ['a site that is not listed', 'https://www.draftkings.com/', /not in rules\/allowlist\.json/],
    ['a file URL', 'file:///etc/hosts', /not http or https/],
    ['a javascript URL', 'javascript:alert(1)', /not http or https/],
    ['a data URL', 'data:text/html,<p>x</p>', /not http or https/],
    ['a browser-internal URL', 'chrome://extensions', /not http or https/],
    ['an about URL', 'about:blank', /not http or https/],
    ['a relative path', 'odds-cell.html', /does not parse/],
    ['a host with no scheme', '127.0.0.1:41731/odds-cell.html', /not http or https|does not parse/],
    ['a command-line switch', '--load-extension=/tmp/extension', /must not start with "-"/],
    ['a switch after a dash', '-http://127.0.0.1:41731/', /must not start with "-"/],
    ['a URL followed by a switch', 'http://127.0.0.1:41731/ --remote-debugging-port=9222', /whitespace/],
    ['a backslash before a second host', 'http://127.0.0.1:41731\\@evil.example/', /backslash/],
    ['a line break', 'http://127.0.0.1:41731/\nhttps://evil.example/', /whitespace/],
    ['a control character', 'http://127.0.0.1:41731/\u0000', /control character/],
    ['an empty string', '', /required/],
    ['a non-string', undefined, /required/],
  ];
  for (const [name, input, reason] of refused) {
    test(`refuses ${name}`, () => {
      const verdict = checkLaunchUrl(input, ORIGINS);
      assert.equal(verdict.ok, false);
      assert.match(verdict.reason, reason);
      assert.equal(Object.hasOwn(verdict, 'url'), false);
    });
  }

  test('refuses everything when the allowlist is empty', () => {
    assert.equal(checkLaunchUrl('http://127.0.0.1:41731/', []).ok, false);
  });
});

describe('readAllowlistOrigins', () => {
  test("reads the repository's allowlist", async () => {
    const origins = readAllowlistOrigins(await readJson(path.join(RULES_DIR, 'allowlist.json')));
    assert.ok(origins.includes('http://127.0.0.1:41731'));
  });

  test('refuses an allowlist that is not exact origins', () => {
    for (const data of [
      { version: 1, origins: ['https://*.example.com'] },
      { version: 1, origins: ['https://example.com/path'] },
      { version: 1, origins: ['http://example.com:8080'] },
      { version: 2, origins: [] },
      { version: 1, origins: 'http://127.0.0.1:41731' },
      { version: 1, origins: [], patterns: ['<all_urls>'] },
      null,
      [],
    ]) {
      assert.throws(() => readAllowlistOrigins(data));
    }
  });
});

describe('check-origin.mjs command line', () => {
  const allowlist = path.join(RULES_DIR, 'allowlist.json');

  async function check(args) {
    try {
      const { stdout, stderr } = await run(process.execPath, [CHECK, ...args]);
      return { code: 0, stdout, stderr };
    } catch (error) {
      return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
  }

  test('prints the normalized URL and exits 0 for an allowlisted origin', async () => {
    const result = await check(['--allowlist', allowlist, '--', 'http://127.0.0.1:41731/odds-cell.html']);
    assert.deepEqual(result, { code: 0, stdout: 'http://127.0.0.1:41731/odds-cell.html\n', stderr: '' });
  });

  test('prints nothing on stdout and exits 1 for any other origin', async () => {
    for (const url of ['https://www.draftkings.com/', 'http://127.0.0.1:9/', '--load-extension=/tmp/x', 'chrome://extensions']) {
      const result = await check(['--allowlist', allowlist, '--', url]);
      assert.equal(result.code, 1, url);
      assert.equal(result.stdout, '', url);
      assert.match(result.stderr, /^refused: /);
    }
  });

  test('refuses when the allowlist is missing or malformed', async () => {
    const dir = await scratch('launch-origin');
    const bad = path.join(dir, 'allowlist.json');
    await writeFile(bad, JSON.stringify({ version: 1, origins: ['https://*.example.com'] }));
    for (const file of [bad, path.join(dir, 'absent.json')]) {
      const result = await check(['--allowlist', file, '--', 'http://127.0.0.1:41731/']);
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^refused: cannot read the allowlist/);
    }
  });

  test('a malformed command line is a usage error', async () => {
    for (const args of [[], ['http://127.0.0.1:41731/'], ['--allowlist', allowlist, 'http://127.0.0.1:41731/'], ['--allowlist', allowlist, '--', 'a', 'b']]) {
      const result = await check(args);
      assert.equal(result.code, 64);
      assert.equal(result.stdout, '');
    }
  });
});

describe('launch.sh, read but never run', () => {
  let script = '';

  before(async () => {
    script = await readFile(LAUNCH, 'utf8');
  });

  test('passes a shell syntax check', async () => {
    // bash -n parses the script and executes none of it.
    await run('/bin/bash', ['-n', LAUNCH]);
    assert.match(script, /^#!\/bin\/bash\n/);
    assert.match(script, /^set -euo pipefail$/m);
  });

  test('checks the origin before it does anything else, against rules/allowlist.json', () => {
    const check = script.indexOf('check-origin.mjs" --allowlist "$allowlist" -- "$1"');
    assert.ok(check > 0, 'launch.sh calls check-origin.mjs with the allowlist and its one argument');
    assert.match(script, /^allowlist="\$repo_root\/rules\/allowlist\.json"$/m);
    for (const later of ['mkdir -p', '"$chrome" \\', 'profile-lock.sh"']) {
      assert.ok(script.indexOf(later) > check, `"${later}" comes after the origin check`);
    }
    // A refusal exits before Chrome can start.
    assert.match(script, /if ! url="\$\(node "\$here\/check-origin\.mjs" --allowlist "\$allowlist" -- "\$1"\)"; then\n  exit 1\nfi/);
  });

  // Who holds the profile is decided by chrome/profile-lock.sh, which
  // profile-lock.test.mjs runs for real. Here the script is only read: it
  // must ask that helper, before it starts Chrome, and refuse on 75 alone.
  test('refuses a profile only when profile-lock.sh says a Chrome is running on it', () => {
    const code = script.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    const asked = code.indexOf('holder_pid="$("$here/profile-lock.sh" "$profile" "$chrome")" || lock_status=$?');
    assert.ok(asked > 0, 'launch.sh asks profile-lock.sh about its own profile and its own Chrome binary');
    assert.ok(asked < code.indexOf('"$chrome" \\'), 'the question comes before Chrome starts');
    assert.match(
      code,
      /if \[ "\$lock_status" -eq 75 \]; then\n  printf 'Chrome is already running on this profile as PID %s\. Quit it, then run this again\.\\n' "\$holder_pid" >&2\n  exit 75\nelif \[ "\$lock_status" -ne 0 \]; then\n  exit "\$lock_status"\nfi/,
    );
    assert.equal(code.split('exit 75').length, 2, 'there is one way to refuse a profile as in use');
    // A live PID is not proof of a running Chrome, so the script no longer
    // judges the lock itself, and it never signals or removes anything.
    for (const banned of ['kill', 'readlink', 'SingletonLock', 'rm ']) {
      assert.equal(code.includes(banned), false, `launch.sh uses ${banned.trim()}`);
    }
  });

  test('starts the installed Chrome on the dedicated profile and prints the PID', () => {
    assert.match(script, /^chrome="\/Applications\/Google Chrome\.app\/Contents\/MacOS\/Google Chrome"$/m);
    assert.match(script, /^profile="\$repo_root\/var\/profiles\/chrome"$/m);
    assert.match(script, /--user-data-dir="\$profile"/);
    assert.match(script, /printf '%s\\n' "\$!"/);
    // Chrome is given the checked, normalized URL, never the raw argument.
    const launch = script.slice(script.indexOf('"$chrome" \\'));
    assert.match(launch, /"\$url" >>"\$log" 2>&1 &/);
    assert.equal(launch.includes('"$1"'), false);
    assert.equal(launch.includes('$@'), false);
  });

  test('passes exactly the documented switches', () => {
    const launch = script.slice(script.indexOf('"$chrome" \\'));
    const switches = [...launch.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((match) => match[0]);
    assert.deepEqual(switches, [
      '--user-data-dir',
      '--profile-directory',
      '--no-first-run',
      '--no-default-browser-check',
      '--force-renderer-accessibility',
    ]);
  });

  test('never loads the extension, opens a debugging port, or alters how the browser presents itself', () => {
    const code = script.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    for (const banned of [
      '--load-extension', '--disable-extensions-except', '--remote-debugging', '--enable-automation', '--headless',
      '--user-agent', '--disable-web-security', '--disable-features', '--enable-features', '--no-sandbox',
      '--ignore-certificate-errors', '--proxy', 'osascript', 'open -', 'cliclick', 'defaults write', 'curl', 'eval ',
    ]) {
      assert.equal(code.includes(banned), false, `launch.sh uses ${banned}`);
    }
  });
});
