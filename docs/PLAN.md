# a11y-harness: a Safari-faithful dev browser for VoiceOver accessibility fixes

Save this entire document verbatim to `docs/PLAN.md` before doing anything else. It is the source of truth for this goal. Re-read the "Top-level goals" and "Decision rules" sections whenever you hit something this plan does not cover.

---

## 1. Motivation

The web is full of controls that work for sighted mouse users and fail for VoiceOver users: `div`s with click handlers and no role, icon buttons with no accessible name, inputs with no label, modals that do not manage focus, and dynamic updates that are never announced. Site owners fix these slowly or never.

The long-term system is an accessibility "software factory":

1. A capture phase identifies broken controls and records what each one does when clicked (network requests, DOM changes).
2. A rule engine applies declarative fixes (role, accessible name, keyboard operability) client-side, kept alive by a MutationObserver.
3. A validation phase proves, through the macOS accessibility API, that the VoiceOver path (AXPress) produces the same effect as the mouse path.

The shipped product will be a Safari Web Extension for macOS and iOS. **This repo is the dev harness**: a minimal macOS browser built on `WKWebView` that runs the same JavaScript fixer core the extension will run. It exists so the fixer and its evals can be iterated on in seconds, without extension signing, App Review, or Safari's per-launch "Allow Unsigned Extensions" toggle.

The target is Darwin only: VoiceOver with WebKit. Windows, NVDA, JAWS, and Chrome are out of scope on purpose.

## 2. Background research (verified facts to build on)

- **Same engine as Safari.** `WKWebView` uses system WebKit, with the same DOM-to-`NSAccessibility` mapping Safari uses. Page content is exposed to the OS as an `AXWebArea` subtree inside the host app's window, and VoiceOver (rotor included) navigates it the same way it does in Safari.
- **Same network stack.** `WKWebView` requests go through WebKit's network process and Apple's system networking, the same path as Safari. TLS ClientHello (JA3/JA4), HTTP/2 settings, and HTTP/3 behavior should match Safari on the same OS build. There is no `navigator.webdriver` flag because nothing automates the view.
- **WebKit version caveat.** On some macOS versions, Safari ships a newer WebKit than the system framework (staged frameworks under `/System/Library/StagedFrameworks/Safari/`). Detect this and record it as a divergence if present.
- **User agent.** By default, `WKWebView` on macOS omits the `Version/x Safari/605.1.15` suffix. Setting `WKWebViewConfiguration.applicationNameForUserAgent` to `"Version/<installed Safari version> Safari/605.1.15"` makes the UA match while WebKit builds the platform portion. Read the version from `/Applications/Safari.app`'s `CFBundleShortVersionString` at launch. Never hardcode it.
- **Isolated worlds.** `WKContentWorld.world(name:)` gives scripts their own JS globals while sharing the DOM, exactly like Safari Web Extension content scripts. A `WKScriptMessageHandler` registered with `add(_:contentWorld:name:)` is reachable only from that world, so page scripts cannot call it.
- **Known Safari-only behaviors that a web view lacks.** These change what sites render, so they are recorded as divergences, never "fixed":
  - Apple Pay is disabled in any web view that injects scripts.
  - Passkeys/WebAuthn need associated domains or Apple's browser entitlement, which the harness does not have.
  - Web push notifications and Keychain password autofill are absent.
  - Some Safari-only globals (for example `window.safari`) are missing.
- **Request observation without page-visible patching.** A `PerformanceObserver` for `resource` entries in the isolated world sees every subresource request's URL, `initiatorType`, and timing. It does not see methods or bodies. Wrapping `fetch`/`XMLHttpRequest` in the page world is detectable (`fetch.toString()` stops returning native code) and is forbidden here.
- **Validation tooling.** Two Swift packages:
  - **AXorcist** (github.com/steipete/AXorcist) reads and acts on the macOS accessibility tree: queries roles and names, and performs `AXPress`.
  - **Peekaboo** (github.com/steipete/Peekaboo) captures screens and drives real (trusted) mouse and keyboard input.

  Read both READMEs and use their documented APIs/CLIs. Do not assume command names or flags.
- **Safari baseline automation.** Do not use `safaridriver` for baselines: WebDriver sessions set `navigator.webdriver` and alter behavior. Use AppleScript `do JavaScript` against Safari (requires Develop > "Allow JavaScript from Apple Events") to read values from real Safari.

## 3. Top-level goals (ranked; higher wins in any conflict)

1. **Safari parity.** Sites must treat the harness as Safari. Anything that makes the harness distinguishable from Safari, beyond the known divergences in section 2, is a bug.
2. **Do no harm (fail closed).** A wrong fix is worse than no fix. A rule that cannot confirm its target (wrong match count, author already supplied a name) does nothing and reports why.
3. **Portability.** The fixer core must run unchanged as a Safari Web Extension content script later. All WebKit-host specifics live in a thin adapter.
4. **Measured, not asserted.** Every claim (parity, fix works, no regression) is backed by an automated check in `scripts/verify.sh` or a recorded artifact in `docs/`.
5. **Gall's Law.** Build the smallest working system first and grow it. One window, one tab, local JSON rules, local fixtures. No capture plugin, cron, LLM labeling, iOS, or extension packaging in this goal.
6. **Humane interface.** The harness itself must be fully VoiceOver-navigable. It also must not steal the user's locus of attention: no modal dialogs, no popups, and diagnostics go in a quiet, toggleable panel.

### Decision rules for the unexpected

- If a choice trades parity for convenience, choose parity and document the cost.
- If a fix's correctness is uncertain, do not apply it. Emit a `skipped` event with a reason.
- If something needs page-world injection, a proxy, a custom `URLProtocol`, or anything that touches TLS, stop. Write the problem to `docs/HUMAN_TODO.md` and route around it.
- If a step needs a human (a permission grant, a login, a manual toggle), check whether it is already satisfied. If not, write exact instructions to `docs/HUMAN_TODO.md`, stop, and say so plainly. Never fake or skip the check.
- If the Vanilla Swift template (section 11) conflicts with this plan on structure, tooling, or conventions, the template wins. If it conflicts on goals, this plan wins.

## 4. Non-goals

Windows, Chrome, Firefox, the Chrome capture plugin, App Store packaging, the Safari Web Extension itself, iOS, multiple tabs, LLM-generated labels, scheduled runs, and remote rule fetching are all out of scope for this goal.

## 5. Preflight (milestone M0; check first, stop if unmet)

Write `scripts/preflight.sh` to verify the following and print exact remediation for each failure:

- macOS and Xcode versions, recorded to `docs/RESULTS.md`.
- `/Applications/Safari.app` exists, and its version is readable.
- The terminal running this session has Accessibility permission (probe with AXorcist).
- Screen Recording permission is granted (probe with Peekaboo).
- Safari "Allow JavaScript from Apple Events" is enabled (probe with a trivial `osascript` `do JavaScript`).
- Node is available for the fixture server and JS unit tests.
- Whether staged Safari WebKit frameworks exist. Record the result.

## 6. Architecture

```
app/                     Swift app (structure per Vanilla Swift template)
  BrowserShell           window, address bar, back/forward/reload, diagnostics panel
  WebViewFactory         WKWebViewConfiguration: UA, data store, content world, scripts
  FixerHost              loads rules, injects core + rules, receives events
  TelemetrySink          JSONL event log (redacted)
probe/                   separate Swift CLI target: AXorcist + Peekaboo eval runner
core/                    fixer core (TypeScript or plain JS), bundled to one IIFE
  src/core.*             rule engine, MutationObserver, keyboard activation
  src/net.*              PerformanceObserver request signatures
  src/adapters/webkit.*  Host impl for WKWebView
  test/                  node + jsdom unit tests
rules/                   *.json rules, hot-reloaded on page reload
fixtures/                deliberately broken local pages + tiny mock API
scripts/                 preflight.sh, verify.sh, baseline/parity scripts
docs/                    PLAN.md, RESULTS.md, divergences.md, HUMAN_TODO.md
```

### WebViewFactory requirements

```swift
import WebKit

let world  = WKContentWorld.world(name: "a11y-fixer")
let config = WKWebViewConfiguration()
config.websiteDataStore = .default()   // persistent; separate from Safari's jar

let safari  = Bundle(path: "/Applications/Safari.app")
let version = safari?.infoDictionary?["CFBundleShortVersionString"] as? String
config.applicationNameForUserAgent = "Version/\(version ?? "unknown") Safari/605.1.15"

let ucc = config.userContentController
ucc.addUserScript(WKUserScript(source: rulesBootstrapJS,   // sets rules in the isolated world
                               injectionTime: .atDocumentStart,
                               forMainFrameOnly: false, in: world))
ucc.addUserScript(WKUserScript(source: fixerCoreIIFE,
                               injectionTime: .atDocumentStart,
                               forMainFrameOnly: false, in: world))
ucc.add(fixerHost, contentWorld: world, name: "fixer")

let webView = WKWebView(frame: .zero, configuration: config)
#if DEBUG
webView.isInspectable = true
#endif
```

- Fail loudly at launch if the Safari version cannot be read. Never fall back to a guessed UA silently.
- Never call `customUserAgent`.
- Never inject into `.page`.

### Fixer core contract

```ts
interface Host {
  rules(): Rule[]                      // provided by adapter
  report(event: FixerEvent): void      // webkit: webkit.messageHandlers.fixer.postMessage
}
```

- Plain DOM APIs only. No WebKit or `browser.*` references outside `src/adapters/`. `verify.sh` enforces this with a grep.
- Bundle with esbuild to a single classic-script IIFE with no runtime dependencies.
- Idempotent: track patched nodes in a `WeakSet`, never with marker attributes.
- MutationObserver re-applies rules to new or replaced nodes. Debounce, and stay cheap on large DOMs.
- Allowed writes: `role`, `aria-*`, `tabindex`, plus a `keydown` listener that maps Enter/Space to `click()` for elements given `role="button"`. Nothing else: no `innerHTML`, no `eval`, no `Function`, no style changes, no node creation or removal.
- Fill, do not overwrite: if the element already has a non-empty computed accessible name or role, skip and report it, unless the rule sets `"override": true`.
- Match-count gate: if `querySelectorAll(selector).length !== expectedMatches`, apply nothing for that rule and report `drift`.

### Rule schema (start here; extend only when a fixture needs it)

```json
{
  "id": "fixture-div-button-save",
  "urlPattern": "http://localhost:8080/div-button.html",
  "selector": "[data-testid='save']",
  "expectedMatches": 1,
  "patch": { "role": "button", "aria-label": "Save draft", "tabindex": "0", "keyboardActivation": true },
  "expect": {
    "axRole": "AXButton",
    "axName": "Save draft",
    "requests": [{ "path": "/api/save", "initiatorType": "fetch" }],
    "dom": { "selector": "#status", "textIncludes": "Saved" }
  }
}
```

### Network signatures

- Use `PerformanceObserver({ type: "resource", buffered: true })` in the isolated world.
- A signature is `(origin, pathname, initiatorType)`. Strip query strings and fragments before anything leaves the page.
- Action correlation: collect entries within a bounded window after an action, then match against the rule's `expect.requests` patterns (subset match, so analytics noise does not fail a rule).

## 7. Security requirements

- **Real sessions.** The harness may hold real logins. Telemetry must never contain cookies, headers, request or response bodies, form values, query strings, or page text beyond the rule's own assertion targets.
- **Local logs only.** Logs go in a gitignored `var/` directory. Add `var/`, `*.jsonl`, and any captured screenshots to `.gitignore` before the first commit.
- **Rules are data.** Validate rule JSON against the schema on load, and reject unknown keys and disallowed attributes. Treat a rule file as code-equivalent input when reviewing.
- **Message handler.** Registered only in the isolated world. Still validate every message's shape and drop anything malformed.
- **Least privilege.** The browser app does not need Accessibility or Screen Recording permission; only the `probe` CLI does. Keep them separate binaries.
- **Hardened runtime.** Keep App Transport Security on. `isInspectable` stays in debug builds only. Do not load arbitrary `file://` URLs from the address bar.
- **Third-party packages.** Pin exact versions of AXorcist, Peekaboo, esbuild, and any test dependencies, and use versions at least two weeks old. Record them in `docs/RESULTS.md`.

## 8. Fingerprinting watchlist

| Vector | Expected state | Check |
|---|---|---|
| User agent | Identical to installed Safari | B1 |
| TLS JA3/JA4, HTTP/2 fingerprint | Identical to Safari | B2 |
| JS surface (CreepJS, BrowserLeaks) | Identical except known divergences | B3 |
| Patched natives (`fetch`, `XMLHttpRequest`, prototypes) | None, ever | E7 + grep in verify.sh |
| Marker attributes or globals visible to the page | None (only the ARIA/tabindex writes rules declare) | E7 |
| Proxy or custom networking | None | grep in verify.sh |
| Apple Pay, passkeys, push, autofill, `window.safari` | Known divergence; document, do not shim | `docs/divergences.md` |
| Staged Safari WebKit vs system WebKit | Record if versions differ | preflight |

## 9. Baseline testing (milestone M2, before any fixes exist)

Run each against both real Safari (via AppleScript `do JavaScript`) and the harness, saving raw outputs under `var/baseline/` and summaries in `docs/RESULTS.md`:

- **B0:** The app builds, launches, loads `https://example.com`, and the reload/back/forward controls work.
- **B1:** `navigator.userAgent` is byte-identical in Safari and the harness.
- **B2:** The TLS/HTTP fingerprint from a JSON echo service (for example `https://tls.peet.ws/api/all`) has identical JA4 and HTTP/2 fingerprint fields. If the service is unreachable, record that and continue; do not swap in a proxy.
- **B3:** Run a JS surface diff using a script of your own that reads a fixed list of `navigator`, `screen`, `window`, and feature-detection values in both browsers, and diff the results. Every difference goes in `docs/divergences.md` with its cause, or is fixed if it is not a known divergence.
- **B4:** AX tree parity. For each fixture page, dump the `AXWebArea` subtree with AXorcist from Safari and from the harness. Normalize away frames, positions, and window chrome, then diff. The diff should be empty, or every line should be explained in `docs/divergences.md`.
- **B5:** The harness's own chrome passes an AXorcist audit: the address bar, buttons, and diagnostics toggle all have roles and names, and are reachable by keyboard.

## 10. Fixtures and evals

### Fixtures (served locally, for example with `npx http-server fixtures -p 8080`, plus a tiny mock API)

Each fixture is broken in one way, and has a known effect when operated correctly:

1. A `div` with `data-testid` and an `onclick` that POSTs to `/api/save`, with no role, name, or tabindex.
2. An icon-only `<button>` containing only an SVG, which fetches `/api/like`.
3. An `<input>` with only placeholder text and no label.
4. A list that updates every few seconds with no live region.
5. A selector whose match count changes after load, to exercise drift handling.

Fixtures 3 and 4 only need role/name/live-region evals; they may have no network effect.

### Per-rule evals (implemented in `probe`, run by `verify.sh`)

- **E1 Match:** The selector matches exactly `expectedMatches`, and the fixer reports `applied`.
- **E2 Name and role:** AXorcist reads the element's AX role and name, and they equal `expect.axRole` and `expect.axName`.
- **E3 Action parity:** A trusted mouse click (Peekaboo) on a fresh page load produces the expected request signatures and DOM assertion. On another fresh load, `AXPress` (AXorcist) on the same element produces the same signatures and assertion.
- **E4 Keyboard:** Tab reaches the element (Peekaboo key input), and both Enter and Space produce the E3 effect.
- **E5 Fail closed:** With the drift fixture, the fixer applies nothing to the drifted rule and emits a `drift` event, and the element's AX role and name are unchanged from baseline.
- **E6 No collateral:** The fixer applies nothing on pages where no rule's `urlPattern` matches. The AX tree diff against B4 is empty.
- **E7 Fingerprint non-regression:** Rerun B1 through B3 with the fixer active. No new differences from Safari.

## 11. Vanilla Swift template

<!-- VANILLA_SWIFT_TEMPLATE
Charlie will attach his Vanilla Swift template alongside this prompt.
Use it for project structure, build commands, Swift version, formatting, linting,
test layout and conventions. Map the app/ and probe/ targets above onto it.
If no template is attached, stop and ask for it before milestone M1.
-->

## 12. Milestones (each ends with `verify.sh` green for everything built so far, then a commit)

- **M0:** Preflight script, repo skeleton per the template, `.gitignore`, and this plan saved to `docs/PLAN.md`.
- **M1:** Browser shell and `WebViewFactory` with UA handling; B0 and B5 pass.
- **M2:** Baseline parity scripts; B1 through B4 recorded, and `docs/divergences.md` written.
- **M3:** Fixer core, rule schema validation, jsdom unit tests, and esbuild IIFE bundle; the portability grep passes.
- **M4:** WebKit adapter, `FixerHost`, `TelemetrySink` with redaction, and the network signature observer; rules hot-reload on page reload.
- **M5:** Fixtures, the mock API, and the `probe` eval runner; E1 through E6 pass for every fixture rule.
- **M6:** E7 passes; `docs/RESULTS.md` is complete.

## 13. Definition of Done

- [ ] `scripts/preflight.sh` passes, and its output is recorded in `docs/RESULTS.md`.
- [ ] The app builds and launches from a single documented command, and B0 and B5 pass.
- [ ] B1 and B2 show identical results to Safari, or B2 is recorded as unreachable with the reason.
- [ ] B3 and B4 have every difference fixed or explained in `docs/divergences.md`.
- [ ] Fixer core unit tests pass. The core contains no host-specific references outside `src/adapters/`, and no page-world injection, proxy, or patched natives exist anywhere in the repo (grep checks in `verify.sh`).
- [ ] Every fixture rule passes E1 through E4. E5 and E6 pass.
- [ ] E7 shows no new fingerprint differences with the fixer active.
- [ ] Telemetry redaction is covered by a test that feeds in a URL with a token query string and a form value, and asserts that neither appears in the log.
- [ ] `docs/RESULTS.md` has a table with one row per check, showing pass/fail and the evidence path.
- [ ] `README.md` explains how to run the harness, add a rule, and run `verify.sh`.
- [ ] `docs/HUMAN_TODO.md` is empty, or lists only items that do not block any check above.
- [ ] `./scripts/verify.sh` exits 0.
