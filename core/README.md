# a11y-harness core

The portable remediation core: one classic-script bundle that applies
reviewed, declarative accessibility repairs to a page, and a gate that runs
owner user scripts. The same bundle runs in the `WKWebView` shell's content
world and as a content script in the Safari and Chrome development
extensions.

It fails closed. A rule is applied whole or not at all, only while its exact
match count holds, and only where the author supplied nothing it would
overwrite. It never creates or removes a node, changes a style or a class,
touches the network stack, or marks the document; what it adds is remembered
in a `WeakMap` and can be taken back.

## Build, test, check

Node 26 and pnpm 10. Node runs the `.ts` sources directly, so there is no
compile step for tests.

```sh
cd core
pnpm install --frozen-lockfile
pnpm run build     # dist/fixer.iife.js, dist/userscripts/*.iife.js, dist/build.json
pnpm test          # node --test, with jsdom
pnpm run check     # static portability and forbidden-pattern check
```

The only dependencies are `esbuild` and `jsdom`, both dev-only and pinned to
exact versions. Nothing is type-checked: the sources are erasable TypeScript,
and a type checker is not among the allowed dependencies.

### Build inputs and outputs

```sh
node build.mjs [--rules <file>] [--allowlist <file>] [--userscripts <dir>]
               [--no-userscripts] [--outdir <dir>]
```

| Input | Default | When absent |
|---|---|---|
| rules | `../rules/fixtures.rules.json` | the core is built alone, and the build says so |
| allowlist | `../rules/allowlist.json` | only loopback `http` rules can validate |
| user scripts | `../userscripts/` | none are built |

An input named on the command line must exist. Any rule, allowlist entry,
registry entry, or site script that fails validation fails the build with
exit status 1, and nothing is written.

| Output | Contents |
|---|---|
| `dist/fixer.iife.js` | the core; a classic script with no imports and no exports |
| `dist/userscripts/<id>.iife.js` | one per enabled user script, behind the scope gate |
| `dist/build.json` | `{ coreHash, rulesHash, userscripts: [{ id, hash, scope, runAt }], esbuild }` |

`coreHash` is the SHA-256 of `fixer.iife.js`. `rulesHash` is the SHA-256 of
the rules file as canonical JSON (keys sorted, no insignificant space), or
`null` when there is no rules file. The build is deterministic: two runs give
identical bytes. `dist/userscripts/` is cleared on every build.

A user-script `hash` is the SHA-256 of that script's bundle with its own
embedded hash replaced by 64 zeros, because a file cannot contain its own
digest. To check one: replace the hash in the file with 64 zeros and hash the
result. The bundle reports this value in its `userscript-ran` event.

## How the host starts the core

Before the bundle runs, the host sets one object in the isolated world:

```js
globalThis.__A11Y_FIXER_BOOTSTRAP__ = {
  adapter: 'wkwebview',                         // or 'webextension'
  bundle: { version: 1, rules: [/* ... */] },   // the rules file content
  allowlist: { version: 1, origins: [/* exact origins */] },
  build: { coreHash: '…', rulesHash: '…' },     // from dist/build.json
};
```

The bundle reads it once, deletes it, validates it, and starts. With no
bootstrap it does nothing. With an invalid one it reports one `invalid-rule`
event and stops; if it cannot even tell which adapter to report through, it
does nothing. It never throws into the page.

- `wkwebview` reports with `webkit.messageHandlers.fixer.postMessage(event)`.
- `webextension` reports with `runtime.sendMessage({ type: 'fixer-event',
  event })`, preferring the `browser` namespace and falling back to `chrome`.
  On an `http://127.0.0.1:<port>` document whose origin is on the allowlist,
  and nowhere else, it also sends the same event with `navigator.sendBeacon`
  to `<origin>/__journal/fixer` as `application/json`.

## Add a rule

Rules live in a rules file (`../rules/*.rules.json`), not in this directory.

```json
{
  "id": "fixture-odds-cell",
  "scope": { "scheme": "http", "host": "127.0.0.1", "port": 41731,
             "path": "/odds-cell.html", "frame": "top" },
  "selector": "[data-testid='odds-home']",
  "expectedMatches": 1,
  "patch": { "role": "button", "aria-label": "Home win, 2.10",
             "tabindex": "0", "keyboardActivation": true },
  "expect": { "axRole": "AXButton", "axName": "Home win, 2.10",
              "dom": { "selector": "#slip-count", "textIncludes": "1" },
              "resources": [{ "path": "/api/slip/add", "initiatorType": "fetch" }] },
  "live": { "actionClass": "add-selection" }
}
```

1. **Scope it exactly.** `scheme` `http` is for `127.0.0.1` or `localhost`
   with an explicit `port`. `https` needs `https://host[:port]` on the
   allowlist. Give exactly one of `path` (the exact pathname) or `pathname` (a
   pattern). `frame` is `"top"`, or `{ "origin": "<allowlisted origin>" }` for
   a document that is a child frame under a top-level page of that origin.
2. **Pick a selector and its exact count.** If the page matches any other
   number of elements, nothing is applied and `drift` is reported.
3. **Write the smallest truthful patch.** Allowed keys: `role` (`button`,
   `link`, `dialog`, `alert`, `status`, `region`, `group`, `list`,
   `listitem`), `aria-label`, `aria-labelledby`, `aria-describedby`,
   `aria-controls`, `aria-live`, `aria-atomic`, `aria-modal`, `tabindex`
   (`"0"` or `"-1"`), `keyboardActivation`, and the four state attributes
   below.
   - A name (`aria-label`, `aria-labelledby`) needs a role: set `role` in the
     same patch, or declare `"targetHasNativeRole": true` when the element
     already has one, such as a real `button`. The name must contain the
     control's visible text.
   - `keyboardActivation: true` needs `role: "button"`. Enter activates on
     `keydown`; Space activates on `keyup`. Both call the element's own
     `click()`, so the action must already exist.
   - `aria-expanded`, `aria-selected`, `aria-pressed`, and `aria-invalid`
     never take a literal. They take a binding the core recomputes as the page
     changes: `{ "bind": { "selector": "#panel", "when": "visible" } }`, where
     `when` is `visible`, `present`, or `has-class` (with `"class": "name"`).
4. **Say what success looks like** in `expect`, and for a live control name
   its `live.actionClass`. The core validates these; the probe uses them.
5. **Build.** `pnpm run build` validates every rule and fails if any is
   rejected, listing each problem with the rule's id.

Pathname patterns are a subset of URL Pattern syntax: literal segments,
`:name` for exactly one non-empty segment, and one final `*` segment for any
remainder (`/event/:id`, `/event/*`). Nothing else is accepted.

A rule never overwrites what the author wrote. If any patched attribute is
already present and non-empty, if the element is natively interactive and the
patch sets a role or `tabindex`, or if the element already has an accessible
name and the patch sets one, the whole rule is skipped and reports `skipped`
with reason `author-semantics`. `"override": true` lifts that, and is only
accepted together with `"overrideReviewed": "<note naming the review>"`.

Put a control's role, name, and `tabindex` in one rule. Two rules may patch
the same element only if they set different attributes.

### What a rule reports

Every event has `v`, `kind`, `t`, `origin`, and `path`, plus names and counts
only. No page text, attribute value, form value, query string, or fragment
can appear in one.

| Kind | Meaning |
|---|---|
| `ready` | the core started; carries `adapter`, `browser`, `build` |
| `invalid-rule` | the loader rejected a rule (`ruleId`), or the whole bootstrap |
| `applied` | the patch was written; `attrs` names the attributes |
| `skipped` | nothing was applied; `reason` is `author-semantics`, `frame`, `schema`, or `budget` |
| `drift` | the match count is wrong; `matchCount` says what it is |
| `reverted` | the core took its patch back; `reason` says why |
| `resource` | a resource an in-scope rule expects was loaded; origin, pathname, initiator type |
| `userscript-ran`, `scope-left` | sent by the user-script gate |

`reverted` is always followed by the event that explains it (`drift` or
`skipped`), except when the document left the rule's scope.

## User scripts

A user script is an ES module in `../userscripts/` whose default export is
`run({ document, window, report, signal })`. The build wraps each enabled
script in its own classic IIFE behind a shared gate. The gate checks origin,
pathname, and frame on the parsed URL, runs the script once per document,
reports `userscript-ran` with the script's id and hash, re-checks scope on
`popstate` and `hashchange`, and on leaving scope aborts `signal` and reports
`scope-left`. A script that throws is contained. A script that finds no host
to report to does not run.

`report` accepts `{ kind, matchCount, attrs, reason }` with a `kind` of
`applied`, `skipped`, `drift`, or `reverted`; the gate adds the script's
identity and the document's origin and path.

A script may import other local files, but only by relative path and only
from inside the user-scripts directory. Keep shared modules in a
subdirectory.

There are two ways to say where a script runs.

### By registry

`../userscripts/userscripts.json`:

```json
{ "version": 1, "scripts": [
  { "id": "fixture-promo-focus", "enabled": true,
    "scope": { "origin": "http://127.0.0.1:41731",
               "pathname": "/promo-overlay.html", "frame": "top" },
    "file": "fixture-promo-focus.js", "runAt": "document_idle" } ] }
```

`origin` is one exact origin on the allowlist. `pathname` is a pattern as
above. `runAt` is `document_start`, `document_end`, or `document_idle`.

### By file name (site scripts)

Any `*.js` file directly in the user-scripts directory that no registry entry
names as its `file` is a site script. Its scope is its file name:

```text
<host>[%3a<port>][%2f<path>].js
```

The name is percent-encoded; `%3a` is `:` and `%2f` is `/`, in either case.

| File name | Runs on |
|---|---|
| `whatslip.com.js` | every path of `https://whatslip.com` |
| `whatslip.com%2fpath%2fwhatever%2fpage.js` | exactly `https://whatslip.com/path/whatever/page` |
| `whatslip.com%2fevents%2f*.js` | `https://whatslip.com/events/` and everything under it |
| `127.0.0.1%3a41731%2fpromo-overlay.html.js` | exactly `http://127.0.0.1:41731/promo-overlay.html` |

- The scheme is `http` only for `127.0.0.1` and `localhost`, which need a
  port. Every other host is `https`, with an optional port.
- One file names one exact host. A `*` in the host, an empty host, user-info,
  a scheme, a host that is not plain ASCII letters, digits, dots, and
  hyphens, a path that does not start with `/`, and a `.` or `..` path
  segment are all rejected with a message naming the file.
- A final `*` segment is the only pattern character. `:`, `?`, `#`, and a
  backslash are not allowed in the path.
- The derived entry is enabled, runs at `document_idle` in the top frame, and
  has the id `site-` plus the file name without `.js`, lowercased, with every
  character outside `[a-z0-9._-]` replaced by `-`. Two files that derive the
  same id, or an id a registry entry already uses, are rejected.
- The origin must be on the allowlist. If it is not, the build fails and
  prints the exact string to add to `rules/allowlist.json`. It never adds it
  for you.

Because every top-level `*.js` file is either a registry script or a site
script, helper modules belong in a subdirectory. Files whose names start with
a dot are ignored.

`node build.mjs --no-userscripts` builds neither kind.

## Layout

```text
src/schema.ts       rule bundle, allowlist, registry, and site-script validation
src/scope.ts        structured scope matching and pathname patterns
src/semantics.ts    existing-semantics detection
src/core.ts         the fixer
src/events.ts       closed event schema and sanitizer
src/net.ts          resource signatures
src/userscripts.ts  user-script scope gate
src/entry.ts        bundle entry; picks the adapter
src/adapters/       wkwebview.ts, webextension.ts, userscript.ts
scripts/check-portability.mjs
build.mjs
test/
```

Host APIs live only under `src/adapters/`. `pnpm run check` enforces that no
other source file mentions `webkit`, `chrome`, or `browser`, with two narrow
exemptions it spells out: `src/events.ts` uses `browser` as the key of the
event schema, and `src/entry.ts`, the composition root, imports the adapters.

## Known limits

- **Custom elements.** A role set through `ElementInternals` is invisible
  from the isolated world, so a custom element with no `role` attribute reads
  as having no role. Check it in the accessibility inspector before writing a
  rule for one.
- **Cloned nodes.** If the page clones a repaired element, the copy carries
  the repaired attributes but not the key listeners, and the core cannot tell
  the copy's attributes from the author's. It reports `drift` or `skipped`
  and leaves the copy alone.
- **History without events.** `history.pushState` fires no event. Scope is
  re-checked on `pageshow`, `popstate`, `hashchange`, and every DOM change,
  which covers a single-page navigation as soon as it touches the DOM.
- **Synthetic clicks.** Keyboard activation calls `click()`, which the page
  sees as an untrusted event. A page that ignores untrusted clicks will not
  respond to it.
