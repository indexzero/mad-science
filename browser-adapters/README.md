---
status: "static build and tests complete; not yet loaded in a browser"
updated: "2026-12-18"
targets:
  - chrome
  - safari
inputs:
  - "core/dist/bootstrap.json (written by scripts/assemble.mjs)"
  - "core/dist/fixer.iife.js and core/dist/userscripts/<id>.iife.js"
  - "core/dist/build.json (when present: its record of the hash each user script reports in its events is checked against the packaged bytes)"
  - "core/src/events.ts and core/src/scope.ts"
outputs:
  - "browser-adapters/dist/chrome"
  - "browser-adapters/dist/safari"
---

# browser-adapters

Packages the shared remediation core as a development Web Extension for
Chrome and for Safari. The adapters install the core and nothing more: no code
here presses, submits, or types into a page.

Both extensions are built from one bootstrap file, so they run the same core
bytes and the same rule data as the `WKWebView` shell.

## Layout

```text
build.mjs                  the build: bootstrap file in, unpacked extension out
webext/                    hand-written sources shared by both browsers
  manifest.template.json   Manifest V3, no icons, no host, no content script
  service-worker.js        records sanitized fixer events in storage.session
  diagnostics.html|css|js  the action popup
chrome/
  launch.sh                starts Chrome on the dedicated profile
  check-origin.mjs         the origin check behind launch.sh
  profile-lock.sh          says whether a running Chrome holds that profile
  README.md                how a person loads and reloads the extension
safari/                    built by the Safari stream from dist/safari
test/                      node:test suites
dist/<target>/             generated, gitignored
```

## Build

```sh
pnpm --dir browser-adapters install --frozen-lockfile
node browser-adapters/build.mjs --target chrome
node browser-adapters/build.mjs --target safari
```

```text
build.mjs --target chrome|safari
          [--bootstrap <file>]     default: <core-dist>/bootstrap.json
          [--core-dist <dir>]      default: core/dist
          [--out <dir>]            default: browser-adapters/dist/<target>
          [--no-userscripts]       package no user script, and record that
```

Exit status is 0 on success, 1 when the build refuses its inputs, and 64 for a
usage error. A build that fails writes nothing: every check runs, and every
output byte exists in memory, before the output directory is touched.

The build reads `core/dist` and nothing upstream of it. It does not look at
`rules/`, `userscripts/`, or `core/src`, so on its own it repackages the
bootstrap file as it was last assembled. After a change to any of those, run
the whole chain:

```sh
pnpm --dir core run build
node scripts/assemble.mjs
node browser-adapters/build.mjs --target chrome
node browser-adapters/build.mjs --target safari
```

### What a build emits

| File | Source |
|---|---|
| `manifest.json` | the template, filled from the bootstrap file and the target table |
| `bootstrap.generated.js` | one statement assigning `{ adapter: "webextension", bundle, allowlist, build }` |
| `fixer.iife.js` | `core/dist/fixer.iife.js`, byte for byte |
| `userscripts/<id>.iife.js` | `core/dist/userscripts/<id>.iife.js`, byte for byte, one per enabled script |
| `service-worker.js` | `webext/service-worker.js` bundled with the core's `events.ts` and the event vocabulary the build generates |
| `diagnostics.html`, `.css`, `.js` | `webext/`, byte for byte |
| `diagnostics-data.generated.js` | one statement assigning the facts the popup shows |
| `build-info.json` | every file above with its SHA-256, the target, and the bootstrap hashes |

`build-info.json` also carries:

- `adapterHash`, the SHA-256 of the canonical JSON of its `files` list. It is
  one value that names the whole extension, for the metadata each evidence
  artifact records.
- `userscripts`, the active user scripts as `{ id, hash, eventHash }`. `hash`
  is the SHA-256 of the packaged file, which the bootstrap file pins.
  `eventHash` is the value the script reports in its `userscript-ran` events.
  They differ because a file cannot hold its own SHA-256: the core build
  hashes each bundle with 64 zeros where the digest goes, then writes the
  digest in. The bootstrap file pins that digest too, as `eventHash`, and
  the build takes it from there after confirming it against the packaged
  bytes (it reads the digest back out of the file and puts the zeros back)
  and against `core/dist/build.json` when that record exists. So
  `eventHash` is a fact about the packaged bytes. Match an event to this
  list by `eventHash`. A bootstrap file written before the key existed is
  still accepted, and the build then derives the value the same way. It is
  `null` for a file that carries no digest of its own when the core build
  left no record of one and the bootstrap file pins none; a value pinned or
  recorded for such a file is refused, because a file can never report its
  own SHA-256. The real core build never writes such a file.
- `options.noUserscripts`, true when the directory was built with
  `--no-userscripts`. An empty `userscripts` list without it means the
  bootstrap file held none.

### What the build refuses

- An allowlist entry that is not one exact origin as `core/src/scope.ts`
  defines it: a wildcard, a path, a query, user-info, a non-loopback `http`
  origin, an `http` origin without a port, an IP literal over `https`, an
  upper-case host, or a default port written out.
- A `fixer.iife.js` or user-script file whose SHA-256 differs from the hash the
  bootstrap file pins.
- A `core/dist/build.json` that does not describe the user scripts being
  packaged: it does not list one of them, or it records for one an event hash
  other than the digest the packaged file carries of itself. A record for a
  file that carries no digest is refused, even when it gives the file's
  SHA-256.
- A bundle whose canonical JSON does not hash to `build.rulesHash`.
- A bootstrap file with a key outside the shared format.
- A user script whose origin is off the allowlist, whose frame is not `top`,
  or whose ID is not one plain file-name segment.
- A manifest key outside the closed set in `build.mjs`, a permission other
  than `storage`, or a pattern the allowlist does not derive.
- An output directory that is not empty and was not produced by this build.

### Host permissions

`host_permissions` and `content_scripts[0].matches` are derived only from
`allowlist.origins`:

| Allowlist origin | Pattern |
|---|---|
| `http://127.0.0.1:<port>` | `http://127.0.0.1/*` |
| `http://localhost:<port>` | `http://localhost/*` |
| `https://<host>[:<port>]` | `https://<host>/*` |

A match pattern cannot be relied on to pin a port, and Safari rejects a port
in a pattern. The core enforces the exact origin, port, path, and frame on
every document it runs in.

### Target differences

The two targets differ only by the `TARGETS` table in `build.mjs`:

| Key | Chrome | Safari |
|---|---|---|
| `background` | `{ "service_worker": "service-worker.js" }` | the same |
| `browser_specific_settings` | absent (Chrome warns on it) | `{ "safari": { "strict_min_version": "16.4" } }` |

Safari 16.4 is the first with `storage.session`. Every emitted file other than
`manifest.json`, `diagnostics-data.generated.js`, and `build-info.json` is
byte-identical between the two targets.

## The service worker

It listens for `{ type: "fixer-event", event }` from this extension's own
content scripts. An event is stored only when the core's `sanitizeEvent`
returns it unchanged; an event the sanitizer would still alter (an unknown
key, an oversized string, a query string on a path) is dropped whole and
counted. It keeps the newest 200 events and a count per kind under one key in
`storage.session`, serialized with a Web Lock. It holds nothing in a global,
calls no tab or scripting API, and makes no network request. The manifest's
extension-page policy starts from `default-src 'none'`, which is meant to
leave it no way to make one; that effect has not been confirmed in either
browser.

The sanitizer is given the names this build declares, as the core's own
reporter in the content script gives it theirs. The build writes them into the
worker as data: every rule ID in the bundle and every packaged user-script ID,
the core and rules hashes and each user script's event hash, the labels the
core uses for a browser (`Chrome`, `Safari`, `Blink`, `WebKit`, `unknown`),
and the scheme and host of each allowlisted origin. So an event is also
dropped when it names a rule, script, or hash this build does not hold,
carries anything but those labels or a dotted version number in its browser
fields, or gives an origin on a host the extension is not injected on. A
content script that calls `runtime.sendMessage` itself cannot put free text
into the record that way.

Two things follow. A page on another port of an allowlisted host is still
heard, because the core reports `ready` there before it enforces the port. And
a `ready` event that names a different build is dropped by this build's
worker. The popup's "Differs from this build" line can therefore appear only
when the worker that recorded the event and the popup's data file come from
two different builds, which is what a rebuild leaves until the extension is
reloaded. Which of its files each browser re-reads before a reload has not
been checked here.

The `resource` field of an event is checked for shape only: its origin may be
any well-formed origin, as in the core's reporter.

## The diagnostics popup

The toolbar button opens a read-only view: the origins the fixer may run on
and whether the browser currently grants each one, the rule count, the core
and rules hashes, the active user scripts, and the recent events. It reads the
generated data file beside it and the service worker's record, and nothing
else.

- "Last page handshake" compares the newest `ready` event with the packaged
  hashes. After a rebuild it says so until the extension and the page are both
  reloaded.
- New events do not redraw the tables while the popup is open. They post one
  polite status message, and Refresh shows them.
- The user-script table shows two hashes for each script: the SHA-256 of its
  packaged file, and under "Hash in events" the value its `userscript-ran`
  events carry. The build reads the second from the packaged bytes, so an
  event can be matched to a row. "Not known" there means the file carries no
  hash of its own.

## Tests

```sh
pnpm --dir browser-adapters test
```

| Suite | What it checks |
|---|---|
| `manifest` | patterns equal the allowlist-derived set; bad allowlists fail; `permissions` is `["storage"]`; no forbidden key |
| `hash-check` | a tampered core or user script fails the build; a user script's event hash is the digest its packaged bytes carry |
| `determinism` | two builds are byte-identical, from any working directory |
| `service-worker` | dropped events, including ones that name what the build does not declare; the 200-event buffer; no state in globals |
| `diagnostics` | popup markup and behaviour |
| `launch-origin` | the origin check behind `chrome/launch.sh`; the script is read, never run |
| `profile-lock` | `chrome/profile-lock.sh` against a scratch profile and stand-in processes; no browser is started |
| `scratch` | two runs of the suite in one checkout do not touch each other's scratch files |
| `dist-guard` | the two comparisons the three suites below rely on, tested on copies |
| `allowlist` | `dist/chrome` and `dist/safari` against `rules/allowlist.json`, `rules/*.rules.json`, and `userscripts/` |
| `no-remote-code` | `dist/chrome` and `dist/safari` hold no remote code and name no location off the allowlist |
| `conformance` | each fixture page through `dist/chrome` and `dist/safari` against the `wkwebview` host; the worker stores what the content scripts report |

The last three check the built directories themselves and never write into
them. Two comparisons stand in front of them:

- Each first compares `dist/<target>`, byte for byte, with a fresh build from
  `core/dist/bootstrap.json` and `core/dist`, and fails, naming the command
  to run, when the directory is missing, was edited, or is out of date
  against those. This cannot see a bootstrap file that is itself older than
  the source files, because the fresh build reads the same file.
- `allowlist` therefore also compares what each directory packages with the
  source files as they are now: the allowlist, every rule in
  `rules/*.rules.json`, and the user scripts `userscripts/` enables, as the
  core's own `collectUserScripts` resolves them. An extension built from an
  out-of-date bootstrap file fails here, by rule or script ID.

Neither rebuilds `core/`, so a `core/dist` older than `core/src` or than a
user script's source is not detected by this suite. `scripts/verify.sh`
rebuilds the whole chain before it runs the suite.

An extension that packages no user script cannot exercise one. When it was
built with `--no-userscripts`, the tests that need a user script are reported
as skipped. When it was not, and `userscripts/` enables a script, they fail.
They never pass on an empty list.

Scratch files go to a directory with a unique name under `test/tmp/`, removed
when each test process ends, so several runs can share one checkout.

`no-remote-code` reads each location literal through to its closing quote and
parses it as a URL. It refuses user-info, an escape sequence in a location, a
scheme other than `http` or `https`, and a quoted `//host` literal, and it
matches the scheme in either case and with escaped slashes. It refuses `eval`
and `Function` as bare references as well as calls. It is a text scan: it
cannot see a location or a name assembled from pieces at run time. It exempts
two strings from its host check: the HTML and SVG namespace identifiers the
core compares with `namespaceURI`. Only the exact quoted string is exempt.

When `core/dist/bootstrap.json` does not exist yet, the suites write an
equivalent file to `test/tmp/bootstrap.json` in the shared format.
`node browser-adapters/test/helpers/synthesize-bootstrap.mjs` prints the path
to use with `--bootstrap`.

## Loading the extensions

Loading an extension is a deliberate action by the person at the browser. See
`chrome/README.md` for Chrome. The Safari stream documents Safari.
