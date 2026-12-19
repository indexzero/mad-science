---
status: "active"
updated: "2026-12-18"
supersedes: "the Safari-only WKWebView plan committed in 492103d"
first_subject: "the signed-out bet slip of draftkings.com"
evidence_table: "docs/RESULTS.md"
---

# a11y-harness: accessibility repair and proof for Safari and Chrome

## 1. Purpose

ADA and WCAG 2.0 AA conformance is where accessibility starts, not where it
ends. A page can pass a mechanical audit and still be unusable with a keyboard
or with VoiceOver. This harness exists to expose that gap and to close it:

1. find web controls that work for a pointer and fail for assistive
   technology;
2. apply narrow, declarative, truthful repairs through thin browser adapters;
3. prove, from outside the browser, that the keyboard path and the macOS
   accessibility path produce the same effect as the pointer path.

The first real subject is the signed-out bet slip of draftkings.com, because
disabled people should be able to bet on sports like anyone else. The
machinery is proven on local fixtures first and on the live pages second.

Accessibility semantics are a user-interface contract. They are never an
authentication or authorization boundary, and this project never weakens
them to make an interface harder to inspect or operate.

## 2. What changed from the previous plan

| Previous plan | This plan |
|---|---|
| Safari/WebKit only; Chrome out of scope | Installed Safari and installed Chrome are separate first-class targets |
| Goal 1 was "sites must treat the harness as Safari" | Dropped. Parity targets are AX mapping and fixture behaviour. Nothing here tries to pass as a person or as another browser |
| Checks B1–B3 and E7 (user agent, TLS, JS surface) | Removed. The development shell sends WebKit's default user agent |
| `urlPattern` string on a rule | Structured scope: scheme, host, port, path, frame |
| One `WKWebView` adapter | One shared core through three adapters: `WKContentWorld`, Safari Web Extension, Chrome extension |
| Local fixtures only | Local fixtures, then the live signed-out bet slip |
| Declarative rules only | Declarative rules, plus owner-authored user scripts as a separate capability |
| Vanilla Swift template to be attached | Resolved: `project.yml` (XcodeGen) is the structure; the template pin is in `docs/RESULTS.md` |

## 3. System

```text
                      validated local rule bundle
                                  |
                    +-------------+-------------+
                    |                           |
          named WKContentWorld        Web Extension content script
                    |                    (isolated world)
                    |                     /            \
             WKWebView shell     Safari extension   Chrome extension
                    |                    |                 |
              WebKit AX tree       WebKit AX tree     Blink AX tree
                    +--------------------+-----------------+
                                         |
                          exact app / PID / window / AXWebArea
                                         |
                              A11yProbe (AX + trusted input)
                                         |
                       pointer + keyboard + AXPress effect matrix
                                         |
                    fixture journal  or  live before/after AX evidence
```

The browsers render. The adapters install the same core. The probe observes
and acts from outside. The fixture server owns ground truth for fixtures. No
component grades its own behaviour, and no cross-browser step may erase a
meaningful difference.

## 4. Repository layout

```text
app/                 one-window WKWebView development shell (unprivileged)
probe/               A11yProbe: AX observation, AXPress, trusted input
core/                portable remediation core (TypeScript), one IIFE bundle
  src/core.ts  src/schema.ts  src/scope.ts  src/net.ts
  src/adapters/wkwebview.ts  src/adapters/webextension.ts
  test/
rules/               declarative rule packs and the origin allowlist
userscripts/         owner-authored scripts and their registry
browser-adapters/
  safari/            development Safari Web Extension wrapper
  chrome/            unpacked development extension
fixtures/
  pages/             mock sportsbook: broken, repaired, native reference
  server/            fixture server, mock API, ground-truth journal
scripts/             permissions.sh, preflight.sh, verify.sh, runners
docs/                PLAN.md, RESULTS.md, divergences.md, HUMAN_TODO.md
stage/1/humanish/    earlier research code; preserved, outside these gates
var/                 gitignored raw evidence
```

## 5. Hosts and adapters

**Development shell.** One window, one tab, `WKWebView`. Address field, back,
forward, reload, and a quiet diagnostics disclosure that shows rule state, the
last remediation event, and active user scripts. Every control has a native
role, name, enabled state, and keyboard path. Diagnostics never appear as a
modal and never take focus. Configuration: `.default()` data store, one named
content world `a11y-fixer`, bootstrap and core at document start in that
world, message handler registered only there, inspectable in debug builds
only, App Transport Security on, arbitrary `file://` navigation rejected.

**Safari and Chrome.** The same generated core bundle and rule data, packaged
as development Web Extensions whose content scripts run in the isolated
world. Host permissions are the loopback fixture host and the exact origins
on the origin allowlist, nothing else: no wildcard host, no remote code, no
background action engine, no CDP, no WebDriver. Match patterns cannot pin a
port, so the shared core enforces exact origin, port, path, and frame.
Enabling an extension is a visible action by the person at the browser and is
never automated.

**Metadata.** Every artifact records browser product, exact version, engine,
profile class, adapter hash, viewport, zoom, display scale, locale, and
reduced-motion state. Tests run one browser at a time.

## 6. Remediation core

```ts
interface Host {
  rules(): Rule[];
  report(event: FixerEvent): void;
  browserMetadata(): BrowserMetadata;
}
```

Core modules use plain DOM APIs and never mention `webkit`, `chrome`,
`browser`, or Swift. Host APIs live under `src/adapters/`.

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
              "resources": [{ "path": "/api/slip/add", "initiatorType": "fetch" }] }
}
```

**Loader.** Rejects unknown keys, invalid or ambiguous scopes, user-info,
unexpected ports, wildcard hosts, an `https` origin that is not on the origin
allowlist, unknown frame policy, unknown patch attributes, an accessible name
on an element that would still have no role, contradictory expectations, and
an empty ID. Scope matching parses URL components and never compares raw
string prefixes.

**Allowed mutations.** `role` where native semantics are absent and the role
is truthful; `aria-label`, `aria-labelledby`, `aria-describedby`; `aria-live`,
`aria-atomic`, and `aria-*` states backed by current application state;
`tabindex` where a real action already exists; and keyboard activation for a
control truthfully repaired as a button or a link. Enter is decided at
its `keyup`, or 100 ms after its `keydown`, and Space at its `keyup`, as a
native button does, and the core decides only after the page has handled the
key: a page that already acts on it by clicking, or an ancestor that cancels
it, gets no second click. A page handler that acts on `keydown` with no
click and no cancel is doubled; such a control needs no keyboard repair. A
held Enter activates once. A state needs a role that supports it, and keyboard activation needs
`tabindex` 0. Nothing else: no style, layout, content, network, prototype, or
business logic changes, and no click action that does not already exist.

**Fail closed.** For each rule in scope: query; compare the exact count;
compute existing native and ARIA semantics; if the count drifted or a
non-empty semantic would be overwritten, emit `drift` or `skipped` and apply
nothing; otherwise apply the whole patch atomically, remember the node in a
`WeakSet`, and never write a page-visible marker. A debounced, bounded
`MutationObserver` re-evaluates the rules in scope on every change, text
changes included. What was applied is checked again each time: a literal
name must still contain the control's visible text, every ID a patch refers
to must still resolve, and a claimed native role must still be there; when
one is not, the patch is taken back and `drift` is reported. A rule whose
node is taken back and patched again five times within ten seconds is
stopped for the document; a node the page replaced is not a flap. An
attribute the author already set to the patch's value is no conflict and
stays the author's. An explicit `override` needs fixture evidence and its
own review, a role is never written over a native role without one, and no
override applies to a native control.

**Review checks.** A repaired accessible name contains the control's visible
text. Native HTML is the reference; ARIA is the constrained fallback.

## 7. Owner user scripts

The owner can run custom JavaScript per page or per URL pattern. It is a
separate capability beside the declarative core, with extension-equivalent
privilege on its scope.

```text
userscripts/userscripts.json     registry, one entry per script
userscripts/<id>.js              ES module with a default export
```

```json
{ "id": "close-promo", "enabled": true,
  "scope": { "origin": "https://sportsbook.example",
             "pathname": "/event/*", "frame": "top" },
  "file": "close-promo.js", "runAt": "document_idle" }
```

```js
export default function run({ document, report, signal }) {
  // plain DOM APIs in the isolated world
}
```

- `scope.origin` is one exact origin on the origin allowlist. `scope.pathname`
  uses URL Pattern pathname syntax against the parsed URL. No wildcard host
  and no raw string prefix.
- The build bundles each enabled script into its own IIFE behind the shared
  scope check, so one script runs unchanged through all three adapters.
  Scripts are local files; there is no remote source and no runtime `eval`.
- Scripts run in the isolated world only. The registry loader rejects unknown
  keys, an off-allowlist origin, a wildcard host, and a missing file.
- Each run emits `userscript-ran` with the script ID and bundle hash. Every
  artifact lists active user scripts. The verifier collects declarative-rule
  evidence with user scripts off.

## 8. Telemetry

The host accepts a closed event schema and rejects malformed types, extra
keys, oversized strings, and unknown event names. The core starts and
reports only on a document whose exact origin is on the allowlist. Local
JSONL may hold rule ID, event kind, origin, a declared path (the rule's or
the script's own path or pattern, and `/` for a page no rule declares, never
the address bar's pathname), match count, allowed attribute
names, monotonic timestamps, and stripped resource signatures
`(origin, pathname, initiatorType)`. It never holds cookies, headers, bodies,
query strings, fragments, form values, credentials, or arbitrary page text. A
`PerformanceObserver` in the isolated world observes resource entries;
nothing wraps `fetch` or `XMLHttpRequest`.

## 9. Probe

`A11yProbe` is a separate command-line target on pinned AXorcist and Peekaboo
AutomationKit revisions. It alone holds Accessibility and Screen Recording
permission. It pins one exact bundle ID, PID, window, and `AXWebArea`, never
searches the desktop by name, and revalidates the target before every action.
A browser switch, focus loss, navigation, redirect, or document replacement
invalidates the target.

| Mode | What it does | Where |
|---|---|---|
| observe | bounded read of the pinned web area; no mutation, no input | fixtures, live subject |
| repair | the extension applies reviewed rules; no input | fixtures, live subject |
| validate | pointer, keyboard, and `AXPress` trials with a declared effect | fixtures |
| live-validate | the allowed live actions only, each gated | live subject |

For each actionable fixture in Safari and in Chrome the evaluator runs three
fresh-load trials: trusted pointer click, keyboard navigation plus Enter or
Space, and AX query plus `AXPress`. Each must produce the same declared DOM
assertion and resource-signature subset within that browser. Role and name
parity alone does not pass. Pointer movement is direct and unhumanized.

## 10. Fixtures: a mock sportsbook

Newly written pages with a fixture API and play data. Nothing is copied from
any real sportsbook. Each fixture has a broken page, a rule that repairs it,
and a native reference page. A fixture names the observed live barrier it
reproduces once that observation exists; until then it names only its catalog
item.

| # | Fixture | Barrier | Effect when operated |
|---|---|---|---|
| 1 | odds cell | clickable `div`, no role, name, or focus | adds a selection |
| 2 | remove icon | icon-only button with no accessible name | removes a selection |
| 3 | stake field | placeholder text, no programmatic label | none; name and role only |
| 4 | stake error | visible validation error, not associated or announced | error exposed and announced |
| 5 | promo overlay | modal with broken initial focus, containment, and focus return | closes and returns focus |
| 6 | live odds | list that updates with no live region | change announced |
| 7 | market disclosure | state never reflected in `aria-expanded` | expands and collapses |
| 8 | slip tabs | tab strip with no tab semantics | switches panel |
| 9 | drift | selector whose match count changes after load | nothing applied; `drift` reported |
| 10 | unmatched | page no rule matches | unchanged |
| 11 | author-correct | author already supplied semantics | unchanged; `skipped` reported |
| 12 | odds grid | twelve price toggles named by price alone, in a board with no table structure | adds or removes a selection; repaired by a site script, not a rule |

Fixture 12 reproduces barrier B1 of
[`subjects/draftkings/BARRIERS.md`](subjects/draftkings/BARRIERS.md) with
invented teams and its own class names. Its site script,
`userscripts/127.0.0.1%3a41731%2fodds-grid.html.js`, and the live subject's,
`userscripts/sportsbook.draftkings.com%2f.js`, differ only in their
selectors: both call `userscripts/lib/grid-context.js`, which gives each
control the reading a data table would give it (row header, column header,
then the control's own visible text). It names a control only while its
group is exactly rows times columns and the control sits on its row header's
line and under its column header on screen, reads only text that is shown,
and takes its name back from any control that stops fitting. The live
script is named for the one measured page, `/`, so it runs on no other path
of the site.

## 11. Live subject: the draftkings.com signed-out bet slip

**In scope.** Pages a visitor reaches without an account, and specifically the
bet slip while signed out. Signed-in pages are out of scope.

**Hosts.** The exact origins that serve the signed-out slip are found by
observation, recorded, and added to the origin allowlist. Both manifests are
generated from that allowlist; a static check fails if they differ.

**Allowed actions**, by pointer, keyboard, or `AXPress`: add a selection,
remove a selection, expand or collapse a slip section, switch a slip tab,
type a stake amount, and close an in-page overlay through its own close
control.

**Refused, by the probe itself:** the place-bet control, any log-in or sign-up
control, anything about identity, age, location, deposit, or payment, and
every secure text field. A rule may label such a control truthfully. Nothing
presses it. Refusal is checked on the live AX node immediately before input.

**Preconditions and gating.** The probe first confirms the declared signed-out
markers; if they are absent or ambiguous that browser is skipped. Each action
needs a y/n at the terminal, or runs unattended only in a window the operator
has declared, after fixture parity has passed in that browser, within a small
action budget at ordinary pace.

**Overlays and challenges.** A promotional, sales, or cookie overlay is page
content: it is closed through its own close control, recorded, and audited as
a barrier. The harness never accepts an offer or a consent. A bot, integrity,
or geolocation control, an access-denied page, a system or browser permission
dialog, navigation off the recorded origins, or a focus change ends the run
in that browser. Nothing here works around one.

**Evidence.** Raw captures are browser-labelled and stay under gitignored
`var/live/draftkings/<browser>/`. AX dumps omit values, cap depth and size,
and redact secure fields. Committed files carry the barrier class, AX role, a
redacted locator, the rule ID and hash, and the outcome, and no page text
beyond a rule's own declared accessible name.

## 12. Permissions and humane operation

The development shell, Safari, Chrome, and adapter code hold no Accessibility
or Screen Recording permission. `scripts/permissions.sh --verify` never
prompts, announces whether it reuses or builds the probe, and bounds every
step with a timeout. `--grant` needs an interactive terminal, requests only
what is missing, and serializes consent UI. No script writes the TCC database
or approves an extension. Ordinary verification does not steal focus, show a
dialog, or move the pointer. Live input needs an explicit armed flag printed
before focus can change, and has an emergency stop.

## 13. Verification

`./scripts/verify.sh --static` runs with no prompt and no foreground input:
Swift build and unit tests; JavaScript unit tests and bundle; schema,
redaction, portability, and forbidden-pattern checks; adapter conformance for
all three hosts on the identical core and rules; manifest checks against the
origin allowlist; user-script registry checks; live action policy tests;
fixture server tests.

`./scripts/verify.sh` adds: permission preflight; app launch and shell AX
audit; raw AX capture in the shell, Safari, and Chrome with the narrow
normalized comparison; pointer, keyboard, and `AXPress` parity in Safari and
Chrome; the live-subject checks; screenshot and artifact checks.

## 14. Gates

| Gate | Passes on |
|---|---|
| G0 reconcile | baseline recorded, static suite green, this plan reviewed |
| G1 foundations | app tests, launch smoke, shell AX audit, Safari and Chrome metadata, raw-tree contract, read-only capture of the live signed-out slip in both browsers, origins recorded, barrier inventory |
| G2 core | unit, schema, portability, malformed-rule, drift, and redaction tests |
| G3 adapters | the same core contract through all three hosts, deterministic fixtures, least-privilege manifests from the allowlist, live action policy tests, one user script through all three adapters, live rule pack validated |
| G4 action parity | pointer, keyboard, and `AXPress` equivalent on every actionable fixture in each browser, then on the allowed live actions |
| G5 conformance | separate raw trees, narrow projection, every divergence fixed or explained, before and after AX evidence for the repaired live slip per browser |
| G6 handoff | full verifier green from the permitted Terminal context, evidence table complete, fresh review with no open blocker |

`docs/RESULTS.md` has one row per gate with a command and an evidence path.
No row passes on prose.

## 15. Out of scope

Windows, NVDA, JAWS, Firefox, and Chrome off macOS. Legal certification.
Signing or store distribution of either extension. Remote rule distribution.
Multiple tabs. Cloud telemetry. Signed-in pages. Placing or confirming any
bet. Circumventing authentication, authorization, consent, or any bot,
integrity, or geolocation control. Human-participant studies and the
Fitts, KLM, GOMS, and Manhole research program in `stage/1/humanish/`, which
is preserved and does not block these gates.
