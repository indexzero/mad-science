# a11y-harness core

The portable remediation core: one classic-script bundle that applies
reviewed, declarative accessibility repairs to a page, and a gate that runs
owner user scripts. The same bundle runs in the `WKWebView` shell's content
world and as a content script in the Safari and Chrome development
extensions.

It fails closed. A rule is applied whole or not at all, only while its exact
match count holds, only where the author supplied nothing it would overwrite,
and only while what the patch declares is still true of the element. It never
creates or removes a node, changes a style or a class, touches the network
stack, or marks the document; what it adds is remembered in a `WeakMap` and
can be taken back.

It runs only on a document whose exact origin is on the allowlist or is the
scope origin of a rule. Anywhere else it sends nothing, observes nothing, and
listens to nothing.

## Build, test, check

Node 26 and pnpm 10. Node runs the `.ts` sources directly, so there is no
compile step for tests.

```sh
cd core
pnpm install --frozen-lockfile
pnpm run build     # dist/fixer.iife.js, dist/userscripts/*.iife.js, dist/build.json
pnpm test          # node --test over test/*.test.ts, with jsdom
pnpm run check     # static portability and forbidden-pattern check
```

Neither command can pass on nothing. `pnpm test` runs
`scripts/run-tests.mjs`, which lists the test files itself and fails when
there are none; a bare `node --test "test/*.test.ts"` exits 0 with `tests 0`
when its glob matches no file. `pnpm run check` fails when `src/` holds no
file, when either bundle entry (`src/entry.ts`, `src/adapters/userscript.ts`)
is missing, when an import leaves `src/` or names a file that is not there,
and when a file under `src/` is a link to one outside it. It scans every file
under `src/`, whatever its extension, because the bundler follows an import
to a `.js` file as readily as to a `.ts` file.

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
| allowlist | `../rules/allowlist.json` | no rule and no user script can validate |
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

An extension match pattern cannot name a port, so both extension manifests
match `http://127.0.0.1/*` and the bundle is injected into whatever else runs
on the loopback address. The core therefore checks the document itself. Only
when the document's exact origin (scheme, host, and port) is on the allowlist
or is the scope origin of a rule does it report `ready`, observe the document,
or add a listener. On any other document it reads and deletes the bootstrap
and does nothing more, and an invalid bootstrap is not reported there either.
An invalid allowlist lists no origin, so with one nothing is reported
anywhere.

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
   with an explicit `port`. The origin must be on the allowlist, `http`
   loopback origins included. Give exactly one of `path` (the exact pathname)
   or `pathname` (a pattern). `frame` is `"top"`, or
   `{ "origin": "<allowlisted origin>" }` for a document that is a child
   frame under a top-level page of that origin.
2. **Pick a selector and its exact count.** If the page matches any other
   number of elements, nothing is applied and `drift` is reported.
3. **Write the smallest truthful patch.** Allowed keys: `role` (`button`,
   `link`, `dialog`, `alert`, `status`, `region`, `group`, `list`,
   `listitem`), `aria-label`, `aria-labelledby`, `aria-describedby`,
   `aria-controls`, `aria-live`, `aria-atomic`, `aria-modal`, `tabindex`
   (`"0"` or `"-1"`), `keyboardActivation`, and the four state attributes
   below.
   - A name (`aria-label`, `aria-labelledby`) or a state needs a role: set
     `role` in the same patch, or declare `"targetHasNativeRole": true` when
     the element already has one, such as a real `button`. The core holds
     that declaration against every match each time it evaluates the rule; on
     an element with no native or explicit role the rule is skipped.
   - A literal `aria-label` must contain the control's visible text (WCAG
     2.5.3). The core checks this when it applies the rule and on every later
     evaluation, and it observes text changes for that purpose. When the text
     no longer fits, it takes the patch back and reports `drift`. The check
     ignores case and white space, and text that is `hidden`, `aria-hidden`,
     or not displayed. A control with no visible text, such as an icon,
     passes, and so does a role that is not named from its content (`dialog`,
     `region`, `group`, `list`, `alert`, `status`) and a form field. **For
     anything that changes, such as a price, use `aria-labelledby` and point
     it at the elements that show the text.** A literal name is right only
     for text that stays put.
   - Every ID in `aria-labelledby`, `aria-describedby`, and `aria-controls`
     must name an element in the document, when the rule is applied and for
     as long as it stays applied. If one stops resolving, the core takes the
     patch back and reports `drift`.
   - `keyboardActivation: true` needs `role: "button"` or `role: "link"`, and
     `tabindex: "0"` so the control can be reached. A button answers Enter and
     Space; a link answers Enter alone. Both call the element's own `click()`,
     so the action must already exist. See "Keyboard activation" below.
   - `aria-expanded`, `aria-selected`, `aria-pressed`, and `aria-invalid`
     never take a literal. They take a binding the core recomputes as the page
     changes: `{ "bind": { "selector": "#panel", "when": "visible" } }`, where
     `when` is `visible`, `present`, or `has-class` (with `"class": "name"`).
     A binding reads one element of the document, so a rule with a state
     needs `"expectedMatches": 1`. The selector must name something that can
     change: `html`, `body`, `:root`, and `*` are rejected, because a binding
     to one of them is a literal. Write `body.menu-open` with `present`, not
     `body` with `has-class`.
   - A state must be one the role supports. Of the roles a patch can set,
     `button` takes `aria-expanded` and `aria-pressed`, `link` takes
     `aria-expanded`, and the others take none of the four. `aria-modal`
     belongs to `dialog`. With `targetHasNativeRole` the element's own role is
     held to the same table when the rule is applied (`aria-invalid` on a
     text field, `aria-selected` on an option or a tab, and so on). The core
     does not verify that a dialog marked `aria-modal="true"` really keeps
     the rest of the page inert; that stays a review check.
4. **Say what success looks like** in `expect`, and for a live control name
   its `live.actionClass`. The core validates these; the probe uses them. A
   resource in `expect.resources` is expected on the document's own origin.
   If another origin serves it, name that one exact origin:
   `{ "path": "/v1/odds", "initiatorType": "fetch", "origin": "https://api.example" }`.
   A resource from any other origin is never reported.
5. **Build.** `pnpm run build` validates every rule and fails if any is
   rejected, listing each problem with the rule's id.

Pathname patterns are a subset of URL Pattern syntax: literal segments,
`:name` for exactly one non-empty segment, and one final `*` segment for any
remainder (`/event/:id`, `/event/*`). Nothing else is accepted.

A rule never overwrites what the author wrote. The whole rule is skipped, and
reports `skipped` with reason `author-semantics`, if any of these holds for
any match:

- a patched attribute is already present and non-empty;
- the element is natively interactive, or sits inside an element that is (a
  `button`, a link, a `label`), and the patch sets a role or `tabindex`;
- the patch sets a role and the element has a native role that is not
  generic: a heading, a list or list item, a landmark (`main`, `nav`,
  `aside`, a top-level `header` or `footer`, a named `section` or `form`), a
  table or one of its parts, a `dialog`, a `figure`, an `img` with no empty
  `alt`, a `fieldset`, and so on. An element with no role worth keeping (a
  `div`, a `span`, a `p`, an unnamed `section`) is fair game;
- the patch sets a name and the element already has one, from `aria-label`,
  a resolvable `aria-labelledby`, a `label`, `alt`, `title`, a `legend`, a
  `caption`, a `figcaption`, an SVG `title`, or, for a role named from its
  content, its content.

`"override": true` lifts that, and is only accepted together with
`"overrideReviewed": "<note naming the review>"`.

Put a control's role, name, and `tabindex` in one rule. Two rules may patch
the same element only if they set different attributes.

### Keyboard activation

Enter activates on `keydown` and Space on `keyup`, with the Space `keydown`
default prevented so the page does not scroll, as on a native button. A held
Enter activates once, not once per repeat.

The core does not act while the key event is still travelling. It decides in
a task of its own, after every listener of the page has run, and activates
only if nobody cancelled the event and no click reached the control in the
meantime. A page that handles the key itself, on the control or by delegation
from an ancestor as most frameworks do, therefore gets one activation and not
two, and a `preventDefault` from an ancestor is respected the way a native
button respects it. A handler that performs the action directly, with no
click and no `preventDefault`, cannot be told apart from no handler; such a
control needs no `keyboardActivation`.

A press ends when focus leaves the control or any key comes up. A key typed
in a field inside the control's shadow root is the field's. All of this is
done from listeners on the window; a patched element gets no listener.

A natively interactive element is never given key handling, with one
exception: a native link made a `button` by a reviewed override answers Enter
itself and is given Space, which every button answers.

### What a rule reports

Every event has `v`, `kind`, `t`, `origin`, and `path`, plus names and counts
only. No page text, attribute value, form value, query string, or fragment
can appear in one.

`path` is a declared value, never the text of the address bar. An event about
a rule carries the rule's own `path`, or its `pathname` pattern as written
(`/event/:id`), wherever the page has navigated since. An event about the
document (`ready`, `invalid-rule`, `resource`) carries the live pathname only
when a rule of this origin names exactly that path, else the pattern of the
first rule of this origin that matches, else `/`. One exemption: on an
allowlisted `http://127.0.0.1:<port>` origin, which is the harness's own
fixture server, a flat `<name>.html` pathname is reported as it is, because
the fixture pages no rule targets are told apart by it.

| Kind | Meaning |
|---|---|
| `ready` | the core started; carries `adapter`, `browser`, `build` |
| `invalid-rule` | the loader rejected a rule (`ruleId`), or the whole bootstrap |
| `applied` | the patch was written; `attrs` names the attributes |
| `skipped` | nothing was applied; `reason` is `author-semantics`, `frame`, `schema`, or `budget` |
| `drift` | the page no longer fits the rule; see the reasons below |
| `reverted` | the core took its patch back; `reason` says why, `attrs` what it removed |
| `resource` | a resource an in-scope rule expects was loaded; origin, pathname, initiator type |
| `userscript-ran`, `scope-left` | sent by the user-script gate |

`reverted` is always followed by the event that explains it (`drift` or
`skipped`), except when the document left the rule's scope.

| Kind and reason | Meaning |
|---|---|
| `drift`, `count-mismatch` | the selector matches another number of elements; `matchCount` says how many |
| `drift`, `schema` | what the patch declares is no longer true; `attrs` names the attribute: `aria-label` when the name no longer contains the visible text, `aria-labelledby`, `aria-describedby`, or `aria-controls` when an ID no longer resolves |
| `skipped`, `author-semantics` | the author's own semantics would be overwritten (see above) |
| `skipped`, `schema` | the rule cannot be applied as written: its selector or binding is invalid, it depends on its own patch, another rule owns the attribute, or `targetHasNativeRole` or a state does not fit the element's role |
| `skipped`, `budget` with a `ruleId` | the rule was applied and taken back five times on one page and is stopped for the document, or it has sent its 256 events for this document and goes quiet (it keeps working) |
| `skipped`, `budget` with no `ruleId` | evaluations or resource events hit their limit |

A cause is reported once, and again only when it changes. While a `drift` or
a `skipped` with reason `schema` (role or state) holds, the rule is evaluated
again on every change and applies as soon as the page fits it.

If the page copies a patched node, by cloning it or by parsing its markup
again, the copy carries the patch and none of the behaviour. Once a rule has
applied in a document, a matching node it holds no record for that carries
every attribute of the patch with exactly the rule's values is treated as
such a copy. If it is the rule's match it is taken over and reported as
`applied`; if the count is wrong it is stripped with the rest, and the
`reverted` event names the attributes.

## User scripts

A user script is an ES module in `../userscripts/` whose default export is
`run({ document, window, report, signal })`. The build wraps each enabled
script in its own classic IIFE behind a shared gate. The gate checks origin,
pathname, and frame on the parsed URL, runs the script once per document,
reports `userscript-ran` with the script's id and hash, and on leaving scope
aborts `signal` and reports `scope-left`. A script that throws is contained.
A script that finds no host to report to does not run.

A single-page site changes its address with `history.pushState` and
`replaceState`, which fire no event. The gate re-checks scope from four
places: `popstate`, `hashchange`, the Navigation API's `currententrychange`
where the engine has it, and a debounced observer of the document, because a
route change always redraws something. That is how a page-scoped script
learns that the site navigated away, and how a script that was out of scope
at load starts once the site navigates into it. A script still runs at most
once per document: after `scope-left` it is not started again. A script
scoped to every path of its origin can never leave, so the gate stops
watching once it has run. On a document of any other origin than the
script's own, the gate installs nothing.

`report` accepts `{ kind, matchCount, attrs, reason }` with a `kind` of
`applied`, `skipped`, `drift`, or `reverted`; the gate adds the script's
identity, the document's origin, and as `path` the script's own `pathname`
pattern as declared (`/promo-overlay.html`, `/events/*`), never the address
the page is at.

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
One scope has one spelling, so those are the only escapes: `%3a` before the
port, `%2f` for each slash, and `%25` for a literal `%` in the path. Every
other character is written as it is, `*` included.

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
- The path must be the pathname exactly as the address bar reports it. A page
  whose address shows `/a%20b` is named `host%2fa%2520b.js`. A name that would
  be normalized to something else, such as one with a trailing encoded space,
  is rejected with the form to use. A port that is the scheme's default is
  left out.
- Two files that derive the same origin and pathname (`whatslip.com.js` and
  `whatslip.com%2f*.js`) are two spellings of one scope, and the build fails
  naming both.
- The derived entry is enabled, runs at `document_idle` in the top frame, and
  has the id `site-` plus the file name without `.js`, lowercased, with every
  character outside `[a-z0-9._-]` replaced by `-`. Two files that derive the
  same id, or an id a registry entry already uses, are rejected.
- The origin must be on the allowlist. If it is not, the build fails and
  prints the exact string to add to `rules/allowlist.json`. It never adds it
  for you.

Because every top-level `*.js` file is either a registry script or a site
script, helper modules belong in a subdirectory. A top-level file that looks
like a script and is not used is named in the build output with the reason:
one whose name starts with a dot, a `.mjs` or `.ts` file no registry entry
names, and a symbolic link, which is never followed. A bundled file must also
be inside the user-scripts directory by its real path: a link in a
subdirectory that points out of it fails the build.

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
scripts/run-tests.mjs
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
- **Copies the core cannot recognize.** A copy of a repaired element is taken
  over only once the rule has applied in this document and only if it carries
  every patch attribute with exactly the rule's values. A copy the page then
  changed, a copy the selector does not match, and markup the page saved and
  restored into a new document all read as the author's own and are left
  alone, with `skipped` and reason `author-semantics`.
- **History without events.** `history.pushState` fires no event. Scope is
  re-checked on `pageshow`, `popstate`, `hashchange`, the Navigation API's
  `currententrychange` where the engine has it, and every change to the
  document, text included. In an engine without the Navigation API, a
  navigation that changes nothing in the document is seen at the next change.
- **Label in name is approximate.** Visible text is read from the DOM, not
  from layout. Text hidden by a clipping technique still counts as visible,
  so a name must include it; text drawn by CSS or an image does not count.
- **Synthetic clicks.** Keyboard activation calls `click()`, which the page
  sees as an untrusted event. A page that ignores untrusted clicks will not
  respond to it. The click comes one task after the key, not inside the key
  event.
- **Closed shadow roots.** A key typed inside a closed shadow root reaches the
  window already retargeted to the host, and cannot be told from a key on the
  host.
- **Flapping stops a rule for the document.** A rule applied and taken back
  five times without the page leaving its scope is stopped until the document
  is reloaded. Leaving the rule's scope through history and coming back is
  not counted, and starts the count again.
