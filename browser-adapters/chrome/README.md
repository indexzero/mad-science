---
status: "written from documentation and static checks; not yet performed in Chrome"
updated: "2026-12-18"
browser: "Google Chrome 159.0.8154.112 on macOS 27.2.1"
extension_directory: "browser-adapters/dist/chrome"
profile_directory: "var/profiles/chrome"
sources:
  - "D-005 result, sections 5, 6, 7, and 8 (verified facts on loading a development extension)"
unverified:
  - "that a new Chrome 159 profile shows no first-launch dialog beyond the two the switches suppress"
  - "that Load unpacked shows no permission dialog in Chrome 159"
  - "that the unpacked extension stays loaded when this profile is restarted"
  - "that the launch script recognizes a Chrome it started earlier: the check compares ps output with the binary path and the --user-data-dir switch the script passes, and was tested with stand-in processes only"
  - "that Chrome 159 replaces a stale SingletonLock link when it starts, which the launch script relies on after a crash"
---

# Loading the fixer in Chrome

Loading this extension is a deliberate click by the person at the browser.
Nothing in this repository automates it: no script opens `chrome://extensions`,
turns on Developer mode, or presses Load unpacked, and no command-line switch
loads the extension. Branded Chrome 159 ignores `--load-extension`, and the
harness does not use a debugging protocol.

The steps below were written from Chrome's documentation and from static
checks. Nobody has yet performed them in Chrome for this build, so the items
listed as unverified above are things to watch for on the first run.

## Before you start

From the repository root, in this order:

```sh
pnpm --dir core install --frozen-lockfile                # once
pnpm --dir browser-adapters install --frozen-lockfile    # once
pnpm --dir core run build                          # core/src and userscripts/ -> core/dist
node scripts/assemble.mjs                          # rules/ and userscripts/ -> core/dist/bootstrap.json
node browser-adapters/build.mjs --target chrome    # core/dist -> browser-adapters/dist/chrome
node fixtures/server/server.mjs                    # fixture server on 127.0.0.1:41731
```

Leave the fixture server running in its own terminal.

The three middle commands are one chain. The adapter build reads only
`core/dist`: it never looks at `rules/`, `userscripts/`, or `core/src`. Run by
itself after one of those has changed, it packages the rules and scripts as
they were when `core/dist/bootstrap.json` was last assembled, and prints the
old `rulesHash`. So after any change to a rule, a user script, the allowlist,
or the core, run all three again.

To check that what was built is what the source files say now:

```sh
node browser-adapters/build.mjs --target safari    # the suite checks both targets
pnpm --dir browser-adapters test
```

The `allowlist` suite fails, naming the rule or the user script, when
`browser-adapters/dist/chrome` does not hold the rules in `rules/` or the user
scripts `userscripts/` enables. It does not rebuild the core, so it cannot see
a `core/dist` that is older than `core/src`.

### Building with user scripts off

```sh
node browser-adapters/build.mjs --target chrome --no-userscripts
```

This packages the core and the rules and no user script, and records in
`build-info.json` (`options.noUserscripts`) that the scripts were left out on
purpose. Pass the flag even when the bootstrap file was itself assembled with
`node scripts/assemble.mjs --no-userscripts`, which is how
`scripts/run.sh --no-userscripts` leaves it. Without the flag the build cannot
tell "left out on purpose" from "assembled before the script was enabled", and
the test suite fails an extension that packages no user script while
`userscripts/` enables one. With the flag, the tests that need a user script
are reported as skipped, not as passed.

## Start Chrome on the dedicated profile

```sh
browser-adapters/chrome/launch.sh http://127.0.0.1:41731/
```

The script prints the PID of the Chrome it started. It uses the profile in
`var/profiles/chrome`, which is separate from your own Chrome profile, and it
opens the fixture index.

The script refuses a URL whose origin is not in `rules/allowlist.json`
(exit 1), and refuses to start a second Chrome on the same profile (exit 75).
If it says Chrome is already running on the profile, quit that Chrome first.

It refuses only when the profile's lock names a Chrome that is running on
this profile right now. Chrome marks a profile in use with a link,
`var/profiles/chrome/SingletonLock`, that names a process ID. After a crash
the link stays, and the ID can later belong to some other program. In that
case the script prints one line that starts "Ignoring a stale profile lock",
names the file, and starts Chrome anyway. It never removes the link and never
stops a process. If Chrome then shows a "profile in use" message of its own,
quit it, delete that one link by hand, and run the script again.

## Load the extension: once per profile

Do these in the Chrome window the script opened.

1. Open a new tab and enter `chrome://extensions`.
2. Turn on **Developer mode** with the toggle at the top right. It must stay
   on: Chrome disables unpacked extensions when it is off.
3. Click **Load unpacked**.
4. Choose the folder `browser-adapters/dist/chrome` inside this repository and
   confirm.
5. On the card named "A11y Harness Fixer (development)", click **Details** and
   look at **Site access**. If it says "On click", change it, because "On
   click" holds the content scripts back until you click the extension.
6. Go back to the fixture tab and reload it. Chrome does not inject content
   scripts into tabs that were already open when the extension was loaded.

The extension asks for one permission, `storage`, and for access to
`http://127.0.0.1/*` plus any `https` origin in `rules/allowlist.json`. If the
card shows anything wider than that, stop and rebuild.

## Confirm the handshake

When the fixer starts on a fixture page it reports one `ready` event to the
fixture server's journal. Open any fixture, for example
`http://127.0.0.1:41731/odds-cell.html`, then read the journal:

```sh
curl -s http://127.0.0.1:41731/__journal
```

The extension is working when the journal holds an entry like this one:

```json
{ "seq": 1, "kind": "fixer",
  "event": { "v": 1, "kind": "ready", "origin": "http://127.0.0.1:41731",
             "path": "/odds-cell.html", "adapter": "webextension",
             "browser": { "product": "Chrome", "version": "159.0.8154.112", "engine": "Blink" },
             "build": { "coreHash": "…", "rulesHash": "…" } } }
```

Check two things in it:

- `adapter` is `webextension` and `browser.product` is `Chrome`.
- `build.coreHash` and `build.rulesHash` equal the `bootstrap` values in
  `browser-adapters/dist/chrome/build-info.json`:

  ```sh
  node -p 'require("./browser-adapters/dist/chrome/build-info.json").bootstrap'
  ```

A match shows that the page ran the build in `browser-adapters/dist/chrome`.
It does not show that this build was made from the rules as they are now:
`build-info.json` only repeats what the bootstrap file held. If you have
edited a rule, the `rulesHash` in the journal must also equal the one
`node scripts/assemble.mjs` prints for the current `rules/`.

No `ready` entry means the extension is not loaded, Site access is holding it
back, or the page was not reloaded after loading. Do the named step again. Do
not work around it.

To start from an empty journal:

```sh
curl -s -X POST http://127.0.0.1:41731/__journal/reset
```

The extension's toolbar button opens a read-only diagnostics view with the
same facts: the hosts it may run on, the rule count, the core and rules
hashes, the active user scripts, and the recent events. Each user script is
listed with two hashes: the SHA-256 of its file, and the hash it reports in
its own `userscript-ran` events. Match an event to a script by the second.

The view shows only events that name what this build declares: its rule and
user-script IDs, its hashes, and pages on the hosts above. Anything else a
content script sends is counted as dropped and not shown.

## Reload after a rebuild

Chrome keeps running the content scripts it loaded until you reload the
extension, so a rebuild alone changes nothing in the browser.

1. Rebuild the whole chain, from the repository root, in this order:

   ```sh
   pnpm --dir core run build
   node scripts/assemble.mjs
   node browser-adapters/build.mjs --target chrome
   ```

   The last command alone is not a rebuild after a change to `rules/`,
   `userscripts/`, or `core/src`: it repackages the bootstrap file as it was
   last assembled, and steps 2 to 4 would then confirm the old rules as if
   they were current. Add `--no-userscripts` to the last command if you built
   with user scripts off before.
2. In `chrome://extensions`, click the reload icon (the circular arrow) on the
   extension's card.
3. Reload the fixture page.
4. Confirm the handshake again. If the journal's hashes still differ from
   `build-info.json`, the old content script is still running: repeat steps 2
   and 3. If you changed a rule, also check that the journal's `rulesHash` is
   the one `node scripts/assemble.mjs` printed in step 1.

The diagnostics view shows the same thing under "Last page handshake": it says
whether the newest `ready` event matches the build that is packaged.

## After a restart of this profile

The extension is expected to stay loaded in `var/profiles/chrome` between
runs. That has not been confirmed on Chrome 159. After each start, look at
`chrome://extensions`: if the card is missing, load it again with the steps
above, and if it is switched off, check that Developer mode is still on.

## What the launch script passes to Chrome

| Switch | Why |
|---|---|
| `--user-data-dir=var/profiles/chrome` | a profile used by nothing else |
| `--profile-directory=Default` | names the one profile inside that directory |
| `--no-first-run` | skips first-run tasks; needed on every start |
| `--no-default-browser-check` | skips the default-browser prompt |
| `--force-renderer-accessibility=complete` | has Chrome build its web accessibility tree for an external client, as it does when a screen reader is running |

It passes nothing else: no extension-loading switch, no debugging port, no
user-agent or feature override.
