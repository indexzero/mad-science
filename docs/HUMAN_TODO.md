# Human TODO

Nothing here blocks static work. Two clicks, one per browser, are needed
before any step that runs through an extension can pass. No script performs
them, and the harness never assumes they happened: a repaired run checks for
the extension's own `ready` event first and stops with a pointer to this
file when it is not there.

## Unlock the Mac before any live step

Responsible process: the macOS login window (screen lock).

Nothing can be measured in a browser, and no extension step can be checked,
while the screen is locked: applications open no window in a locked session
and no input reaches one. The harness never tries to get past the lock. On
2026-12-19 at 02:20Z the session had been locked and idle for about three
hours, and every browser and shell step stopped there.

Unlock the Mac. To keep the display awake so that it does not lock again in
the middle of a long run, you can also run this in the Terminal window the
harness runs from (eight hours, ends by itself, changes no setting):

```sh
caffeinate -d -t 28800 &
```

`bash scripts/live.sh` checks for a locked screen first and says so.

## Done

- macOS permissions. `./scripts/permissions.sh --verify` exits 0 from
  Terminal.app with Accessibility, Screen & System Audio Recording, Automation
  access to Safari, and Safari JavaScript from Apple Events all granted
  (2026-12-18, `var/g0/permissions-verify-2.txt`). Run the harness from that
  same Terminal.app context. If the context changes, verify again; use
  `--grant` only when verification reports a missing permission.

## Load the extension in Chrome: once per dedicated profile

Responsible process: Google Chrome on the profile `var/profiles/chrome`.

```sh
./browser-adapters/chrome/launch.sh http://127.0.0.1:41731/
```

Then, in the Chrome window that opens:

1. Go to `chrome://extensions`.
2. Turn on **Developer mode**, top right.
3. Click **Load unpacked** and choose `browser-adapters/dist/chrome`.

The extension stays loaded when that profile restarts. After any rebuild,
press the extension's reload arrow on the same page. Full notes, including
what to watch for on a first run:
[`browser-adapters/chrome/README.md`](../browser-adapters/chrome/README.md).

## Load the extension in Safari: once per Safari launch

Responsible process: Safari.

```sh
./browser-adapters/safari/build.sh
```

It prints the folder and the menu path. Then, in Safari:

1. Once ever: **Safari > Settings > Advanced**, check **Show features for
   web developers**.
2. **Safari > Settings > Developer**, click **Add Temporary Extension…**,
   and choose `browser-adapters/dist/safari`.
3. Open a page on each site the harness uses, click the extension's toolbar
   button, and choose **Always Allow on This Website**: once for
   `http://127.0.0.1:41731/`, once for `https://sportsbook.draftkings.com/`.

Safari removes a temporary extension when it quits, so this is repeated
after every Safari launch. Full notes, and where each grant is revoked:
[`browser-adapters/safari/README.md`](../browser-adapters/safari/README.md).

## Check that it took

With the fixture server running (`./scripts/fixture-server.sh`, or any
repaired run, which starts its own):

```sh
node scripts/matrix.mjs --browser chrome --variant repaired --channels checks
node scripts/matrix.mjs --browser safari --variant repaired --channels checks
```

Each prints `handshake: the fixer extension is active in <browser>` and
writes `var/matrix/<browser>/handshake.json`, or stops and says the extension
is not active, or that it was built from other inputs and needs a rebuild
and a reload.

`scripts/verify.sh --static` is for noninteractive development checks and
does not satisfy the final live verification, which is `./scripts/verify.sh`.
