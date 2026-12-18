---
status: "written from the D-005 result and static checks; not yet performed in Safari"
updated: "2026-12-18"
browser: "Safari 27.2 (22625.2.8.11.9) on macOS 27.2.1"
route: "temporary extension added from an unpacked folder; no Xcode wrapper"
extension_directory: "browser-adapters/dist/safari"
build_command: "./browser-adapters/safari/build.sh [--no-userscripts]"
static_check: "node browser-adapters/safari/check.mjs"
sources:
  - "D-005 result, sections 1, 2, 3, 4, 7, 8, and 10 (verified facts on loading a development extension in Safari 27.2)"
unverified:
  - "whether the extension's checkbox is already on after Add Temporary Extension"
  - "whether a site grant given earlier survives adding or reloading the extension"
  - "that Safari 27.2 accepts the pattern http://127.0.0.1/* and applies it to port 41731"
  - "the layout of the access popover behind the toolbar button"
  - "which origin Safari gives a content script's request, which the journal handshake depends on"
  - "whether a temporary extension can be turned on in a profile other than the default one"
  - "what exactly triggers Safari's click-interference guard"
  - "that Safari accepts the extension's content security policy and runs its service worker and popup as built"
  - "whether Safari writes any file of its own into the folder of a temporary extension; the static check would report such a file"
---

# Loading the fixer in Safari

Enabling this extension is a deliberate click by the person at the browser.
No script in this repository adds or enables the extension, grants it a site,
or answers a Safari prompt for you.

Nothing under `browser-adapters/safari/` starts Safari or any other
application. Two scripts elsewhere in the repository do start Safari, for
their own purposes, and neither touches the extension:

- `scripts/matrix.mjs` opens fixture pages in Safari for a fixture run.
- `scripts/permissions.sh --grant` starts Safari in the background so macOS
  can ask for the Automation grant.

These steps were written from Apple's documentation, from the interface
strings in the installed Safari 27.2, and from static checks. Nobody has yet
performed them for this build. The items listed as unverified above are the
things to watch for on the first run. Where a fact is unverified, the steps
take the cautious path and say so.

## How it is loaded

Safari 18.4 and later add an unpacked extension folder directly, as a
temporary extension, with no Xcode project. The installed Safari 27.2 has that
control. So the build produces a folder, and you add the folder.

There is no Xcode wrapper app. This Mac has no code-signing identity, so a
wrapper built here would still need "Allow unsigned extensions" switched on at
every Safari launch. It would add a converter, a build, and an app to run, and
remove no step.

## Build

From the repository root:

```sh
pnpm --dir core install --frozen-lockfile
pnpm --dir core run build                                # writes core/dist
pnpm --dir browser-adapters install --frozen-lockfile
./browser-adapters/safari/build.sh                       # writes browser-adapters/dist/safari
node fixtures/server/server.mjs                          # fixture server on 127.0.0.1:41731
```

Leave the fixture server running in its own terminal.

`build.sh` does four things in order and stops at the first that fails:

1. `node scripts/assemble.mjs` writes `core/dist/bootstrap.json` from the rule
   packs, the allowlist, and the user-script registry. It runs every time, so
   the folder is never built from rule data older than `rules/` or
   `userscripts/userscripts.json`. If assemble refuses a rule, you see its
   reason here and nothing is built.
2. `node browser-adapters/build.mjs --target safari` writes the folder.
3. `node browser-adapters/safari/check.mjs` checks the folder. See "The static
   check".
4. It prints the folder and the steps below.

It reads the installed Safari's version and starts nothing. Running it again
writes the same bytes.

`build.sh` does not build the core. After you change anything under `core/`
or `userscripts/`, run `pnpm --dir core run build` first.

| Exit | Meaning |
|---|---|
| 0 | built and checked; the folder is ready to add |
| 1 | assemble, the build, or the static check failed. A folder from an earlier run may still be there: do not load it, and do not reload it in Safari |
| 64 | an argument other than `--no-userscripts` or `--help` |
| 66 | the core is not built; the message names the command to run |
| 69 | a tool is missing: Node 26, the build dependencies, or Safari 18.4 or later |

### With user scripts off

Declarative-rule evidence is collected with user scripts off
(`docs/PLAN.md`, section 7). Build that folder with:

```sh
./browser-adapters/safari/build.sh --no-userscripts
```

The `userscripts` line of the check output says which folder you built:

| The line says | The folder holds |
|---|---|
| `userscripts  fixture-promo-focus 05d9…` | the user scripts named, each with its hash |
| `userscripts  (none packaged)` and a `note` line naming the scripts left out | no user script; it was built with `--no-userscripts` |
| `userscripts  (none packaged: the bootstrap file lists no user script)` | no user script, because none is enabled, or `core/dist/bootstrap.json` was assembled with `--no-userscripts` |

`build.sh` assembles the bootstrap file with user scripts each time, so the
third line appears after `build.sh` only when the registry enables no script.
A folder built by hand from a bootstrap file that listed none goes stale when
that file is assembled again with them: the check then fails with
`E_USERSCRIPTS_STALE` until the folder is rebuilt.

After either build, reload the extension in Safari; see "Reload after a
rebuild". Run `build.sh` with no argument to package the user scripts again.

## Load the extension: once per Safari launch

Do this before the harness starts any accessibility activity. See "If Safari
refuses to add the extension" for why.

1. Once ever: **Safari > Settings > Advanced**, check **Show features for web
   developers**.
2. **Safari > Settings > Developer**, click **Add Temporary Extension…**.
3. Authenticate at the unsigned-extension prompt, with your password or
   Touch ID.
4. Choose the folder `browser-adapters/dist/safari` inside this repository and
   click **Select**. Safari switches to the Extensions tab and lists
   "A11y Harness Fixer (development)" under Temporary. If its checkbox is off,
   select it. Whether it starts on is not verified.

The extension asks for one permission, `storage`, and for the hosts on the
`hosts` line that `build.sh` prints. Today that is `http://127.0.0.1/*` alone.
The static check fails a folder whose manifest asks for anything else. If
Safari shows anything wider, stop and rebuild.

## Grant access to the listed sites

Safari runs no content script on a site until you grant that site. The sites
are the origins in `rules/allowlist.json`. `build.sh` prints them on its
`origins` line. Today there is one: `http://127.0.0.1:41731`.

For each origin:

1. Open a page on it. For the fixtures, open `http://127.0.0.1:41731/`.
2. Click the extension's button in the toolbar. Safari shows a badge on it
   when the extension is waiting for access.
3. Choose **Always Allow on This Website**. **Allow for One Day** also works
   and expires by itself.
4. Reload the page. The first grant applies from the next load, and only then
   does the fixer run at document start.

Never choose **Always Allow on Every Website…**. Grant one listed site at a
time.

The layout of that popover is not verified. If the toolbar offers no such
choice, grant the site in settings instead: **Safari > Settings > Websites**,
select the extension, and set the site to **Allow**.

A match pattern cannot name a port, so the grant covers the host. Each rule
applies only on the exact origin, port, path, and frame it names. On any other
port of `127.0.0.1` no rule matches and the fixer changes nothing. It still
notes one `ready` event, with that page's origin and path, in the extension's
own diagnostics record, and sends nothing to the journal.

## Confirm the handshake

When the fixer starts on a fixture page it reports one `ready` event to the
fixture server's journal. Open a fixture, for example
`http://127.0.0.1:41731/odds-cell.html`, then read the journal:

```sh
curl -s http://127.0.0.1:41731/__journal
```

The extension is working when the journal holds an entry like this one:

```json
{ "seq": 1, "kind": "fixer",
  "event": { "v": 1, "kind": "ready", "origin": "http://127.0.0.1:41731",
             "path": "/odds-cell.html", "adapter": "webextension",
             "browser": { "product": "Safari", "version": "27.2", "engine": "WebKit" },
             "build": { "coreHash": "…", "rulesHash": "…" } } }
```

Check two things in it:

- `adapter` is `webextension`, `browser.product` is `Safari`, and
  `browser.engine` is `WebKit`.
- `build.coreHash` and `build.rulesHash` equal the values in the folder you
  added:

  ```sh
  node -p 'require("./browser-adapters/dist/safari/build-info.json").bootstrap'
  ```

  The static check fails a folder whose `build-info.json` disagrees with the
  bootstrap file or with the files beside it, so these are the hashes that
  were checked.

The `ready` entry is the same whether or not the folder packages user
scripts: the two hashes cover the core and the rules. To tell the two folders
apart, read the `userscripts` list printed by the command above, or the
`userscripts` line of the check output.

The toolbar button also opens a read-only diagnostics view. Its "Last page
handshake" line says whether the newest `ready` event matches the packaged
build. It reads the extension's own record, not the journal.

| What you see | What it means | What to do |
|---|---|---|
| No `ready` entry, and the diagnostics view shows no event | The extension is not added, its checkbox is off, the site is not granted, or the page was not reloaded | Do the named step again |
| Still no event after every step was done again | Safari 27.2 may not apply `http://127.0.0.1/*` to port 41731. That is not verified | Record it as a Safari divergence. Do not edit the manifest or widen the pattern |
| The diagnostics view shows `ready`, and the journal has no entry | The fixer ran, and its journal request did not arrive. Which origin Safari gives that request is not verified | Record it as a Safari divergence. Do not work around it |
| A `ready` entry whose hashes differ from `build-info.json` | An older content script is still running | Reload the extension, then the page |

Safari can be slow to inject on a cold start. Wait a few seconds and reload
before you conclude that nothing ran.

To start from an empty journal:

```sh
curl -s -X POST http://127.0.0.1:41731/__journal/reset
```

## Reload after a rebuild

Safari keeps running the files it loaded, so a rebuild alone changes nothing
in the browser.

1. If you changed anything under `core/` or `userscripts/`, run
   `pnpm --dir core run build`. `build.sh` cannot see a core build that is
   older than its sources.
2. Run `./browser-adapters/safari/build.sh`, with `--no-userscripts` if that
   is the folder you want. It runs `node scripts/assemble.mjs` itself, so a
   rule you edited is in the folder, or assemble's refusal is on your screen.
   If it exits with anything but 0, stop: the folder in Safari is the old one.
3. **Safari > Settings > Extensions**, select the extension in the Temporary
   list, and click **Reload**.
4. Reload the page.
5. Confirm the handshake again. If the toolbar button shows a badge, the site
   grant did not carry over: grant the site again and reload.

If you run `node browser-adapters/build.mjs --target safari` by hand instead
of `build.sh`, run `node scripts/assemble.mjs` before it and
`node browser-adapters/safari/check.mjs` after it.

## After Safari quits, or after 24 hours

Safari removes a temporary extension when it quits and after 24 hours. Repeat
steps 2 to 4 of "Load the extension", then check each site grant. Step 1
stays set. Keep Safari running for the length of a session.

## Where each grant can be revoked

| What you allowed | Where you allowed it | Where to revoke it |
|---|---|---|
| Web developer features | Safari > Settings > Advanced, "Show features for web developers" | Clear the same checkbox |
| Unsigned extensions, by authenticating | The prompt after "Add Temporary Extension…" | Quit Safari: the allowance resets and the temporary extension is removed. If "Allow unsigned extensions" is checked in Safari > Settings > Developer, clear it |
| The extension | Its checkbox in Safari > Settings > Extensions | Clear the checkbox to switch it off. Quit Safari to remove it |
| Access to a site | The toolbar button, "Always Allow on This Website" | Safari > Settings > Websites, select the extension, and set the site to "Ask" or "Deny". Or Safari > Settings > Extensions, select the extension, and click "Edit Websites" |
| The extension in one profile | Safari > Settings > Profiles, the profile, Extensions | Clear it in the same list |

A site grant is not tied to a profile. It applies in every profile, in
private browsing, and in windows with no profile.

## A dedicated profile

- Safari has no command-line option, URL scheme, or scripting command that
  creates or selects a profile. A person does both.
- Create one: **Safari > Settings > Profiles**. For the first profile click
  **Start Using Profiles**. Name it and click **Create Profile**.
- Extensions are off in every new profile. Turn this one on at **Safari >
  Settings > Profiles**, select the profile, **Extensions**.
- Open a window in it: **File > New Window > New [profile name] Window**.
- The profile separates history, cookies, and website data. It does not
  separate site grants: those apply across all profiles.
- Safari 27.2 has **Safari > Settings > Websites > Open Links With Profile**.
  Whether it applies to loopback addresses is not verified.

Whether a temporary extension can be turned on in a profile other than the
default one is not verified. If the profile's Extensions list does not offer
it, run the fixtures in the default profile and record the profile class as
default in the evidence. Do not look for another way to load it.

## If Safari refuses to add the extension

Safari guards the "Add Temporary Extension…" click against software that can
interfere with clicking. Apple says that software with accessibility or
screen-recording features can trip the guard. The harness's probe is such
software. What exactly trips it is not verified.

- If Safari asks "Safari detected an app or service that interfered with
  clicking. Are you sure you want to add a temporary extension?", answer it
  yourself.
- If Safari says "a temporary extension could not be added. After quitting
  the app or service, you can try to add a temporary extension again", quit
  the probe and any screen recorder, then repeat from step 2.

That guard is yours to answer. Nothing in this directory answers, dismisses,
or avoids it.

## The static check

```sh
node browser-adapters/safari/check.mjs
```

It reads `browser-adapters/dist/safari`, `core/dist/bootstrap.json`,
`rules/allowlist.json`, and the rule packs `rules/*.rules.json`, and starts
nothing. `build.sh` runs it, and so does `scripts/verify.sh`. It exits 0 when
all five checks pass and 1 otherwise.

| Check | Passes when |
|---|---|
| `hosts` | `host_permissions` and the core's `matches` equal the set derived from the allowlist; each user script is scoped to one allowlisted origin exactly, port included, and matches only that origin's host; no other manifest key holds a URL or a match pattern; and `activeTab` is absent |
| `manifest` | the manifest holds only the keys the build emits, each written once; `permissions` is exactly `["storage"]`; `background` is exactly the packaged service worker; a content script holds only `matches`, `js`, `run_at`, and `all_frames`, with every frame for the core and the top frame for a user script; and the content security policy starts from `default-src 'none'` and names no source but `'self'` and `'none'` |
| `hashes` | `fixer.iife.js`, every user script, and the packaged rule data match the hashes in the bootstrap file; no content script loads a file those hashes do not pin; and the rule packs in `rules/` hash to the bootstrap file's `rulesHash`, so the bootstrap file is current with them |
| `files` | every file in the folder is listed in `build-info.json` with the size and hash the build recorded; the folder holds no other file and no symbolic link; the hashes in `build-info.json` agree with the bootstrap file; and a folder built with user scripts on holds every user script the bootstrap file lists |
| `safari-keys` | the manifest holds none of the nine known cases of something Safari 27 rejects or silently ignores: Manifest V2, a port or a non-http scheme in a pattern, `include_globs`, `exclude_globs`, `update_url`, a persistent background, a service worker beside `background.scripts`, settings for another browser, or a version range that excludes Safari 27.2 |

A failure names the check, a code, and the place in the manifest or the
payload that is wrong. Do not load a folder that fails.

What the check does not prove:

- The nine `safari-keys` cases are the ones the D-005 result records. They
  are not every key Safari ignores. A key outside the build's own set fails
  the `manifest` check whatever Safari does with it.
- `build-info.json` is written by the build. A folder whose files and record
  were both rewritten to agree passes the `files` check.
  `pnpm --dir browser-adapters test` compares the folder with a fresh build,
  byte for byte.
- The rule packs are compared with the bootstrap file. Whether the core was
  rebuilt after `core/` or `userscripts/` changed is not compared: run
  `pnpm --dir core run build`.
- A file the check does not know fails it, and the build never deletes a file
  it did not write. If the check names such a file, for example a `.DS_Store`
  that Finder left, delete that file and run the check again.

Two options state what you expect:

```sh
node browser-adapters/safari/check.mjs --userscripts packaged   # fail unless every listed user script is in the folder
node browser-adapters/safari/check.mjs --userscripts none       # fail if any user script is in the folder
```

`build.sh` passes the one that matches how it was run.

```sh
node --test browser-adapters/safari/test/
```

The tests give each check passing and failing cases, compare this check's
pattern and hash derivation with the build's, check the real build's output,
and run `build.sh` as a copy in a scratch directory with a stand-in Safari
`Info.plist`. They also read `build.sh` as text and fail if anything but
`node`, `plutil`, and `cat` could run from it. They start no browser and write
nothing into the repository.
