# farnsworthbox

A working experiment in declarative capability binding for an untrusted
WebAssembly Component. Stage 2: tried; nothing depends on it.

```html
<washe-sandbox src="./notes.component.wasm" posture="confined">
  <washe-store name="notes" access="read-write"></washe-store>
  <washe-output target="shell"></washe-output>
</washe-sandbox>
```

There is **one guest implementation**, a notes command compiled from JavaScript
into a real WebAssembly Component using jco's QuickJS backend. The demo creates
two independent instances of that guest. The two child elements request host
capabilities; they are not guests.

## Run it

```sh
cd stage/2/farnsworthbox
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm start
```

Open [http://127.0.0.1:8791](http://127.0.0.1:8791). Node 24+ and pnpm 10.34.0
are required. The server binds only to loopback.

Save a note in A, then read from B: B is empty. Read from A to retrieve the note.
Select read-only access to revoke the current admission, then click **Re-admit**
to create a fresh sandbox. Its reads succeed and its writes are refused.
Removing or re-admitting an instance clears its temporary store.

Rebuild after changing the guest, WIT, Worker, or shared policy. Generated
components, bindings, catalog, and Worker entry live in ignored `generated/`.
The normal server exposes only the notes artifact. Test guests are available
only when the acceptance suite starts the server with `--test-fixtures`.

## What is implemented

```mermaid
flowchart LR
  D["Web Component declaration"] --> A["Host policy + verified build catalog"]
  A --> L["Loader: prepare, then activate"]
  L --> W["Trusted adapter in a dedicated Worker"]
  W --> G["Untrusted QuickJS guest inside Wasm"]
  G -->|WIT imports| W
  W <-->|MessagePort| B["Per-instance capability broker"]
  B --> S["Private temporary notes store"]
  B --> O["Shell output as text"]
```

- **Admission:** one supported posture, one notes mount, one shell output.
  Unknown elements, attributes, postures, bindings, and duplicate capabilities
  are refused. A host-owned allowlist can further restrict the artifact or
  require read-only storage. Markup cannot expand that policy.
- **Artifact verification:** the build reads actual component metadata with
  jco and records the original binary plus every executable derivative's size
  and SHA-256 digest. The loader verifies those bytes before executing them.
  Only the expected store/output imports and command exports are admitted.
- **Isolation:** the guest executes inside QuickJS compiled to Wasm. It has
  no browser `fetch`, IndexedDB, DOM, BroadcastChannel, or native
  `postMessage`. Its only host imports are store and output; ambient WASI
  is stubbed during compilation.
- **Brokering:** each admission gets a separate port and broker-owned store.
  Guest-supplied names or instance IDs never select another instance.
  Both the Worker adapter and the page broker enforce operation budgets.
  Read-only bindings refuse writes while retaining subsequent read access.
- **Lifecycle:** initialization cannot exercise capabilities. Activation follows
  successful initialization. Removal, a declaration edit, a trap, or a deadline
  revokes the admission, closes the ports, and terminates the Worker.
  Every delayed broker operation rechecks liveness immediately before its effect.
  Reconnection and explicit restart create a fresh admission; old handles stay
  revoked. Completed effects are not rolled back.
- **CSP:** the page and Worker receive different response policies.
  The Worker permits verified blob module loading and Wasm compilation, denies
  network connections, JavaScript string evaluation, and child Workers.
  Those are tested separately from the guest's missing browser globals.

The host API is deliberately small: `element.ready` resolves after activation;
`element.run('put', text)` and `element.run('get')` invoke the command;
`element.restart()` explicitly re-admits a declaration.
Active `element.grants` is an immutable snapshot.
`washe-state` reports lifecycle changes and `washe-output` carries bounded text
to the trusted shell renderer.

## The asynchronous seam

The WIT imports are synchronous, but actual storage communication uses
asynchronous MessagePort messages:

1. The guest calls `store.put(request-id, value)` or `store.get(request-id)`.
2. The adapter queues a broker request and returns immediately.
3. The broker enforces the grant and sends a reply.
4. The adapter calls the guest's `store-result` export.
5. The guest writes the result through its output import.

This explicit callback contract works across the tested engines without JSPI,
SharedArrayBuffer, or blocking Atomics. It also makes the asynchronous seam
visible in the guest ABI; ordinary synchronous filesystem code cannot use it
unchanged. WIT's typed boundary does not eliminate the need to design that seam.

QuickJS receives an absent WIT option as `null`; the generated jco host binding
uses `undefined`. The notes guest handles that distinction. Ordinary policy
denials return a result; throwing through this QuickJS build can trap the
component, so genuine traps revoke the whole instance.

## Enforced bounds

| Boundary | Limit |
| --- | --- |
| Artifact download phase / Worker initialization phase | 8 seconds each |
| One command | 1.5-second host watchdog; one command in flight |
| Command text, one stored note, one output message | 16 KiB UTF-8 each |
| Output per command | 64 messages and 32 KiB total |
| Store requests per command | 8 outstanding, 16 total; no duplicate IDs |
| Artifact files | 8 MiB each, at most 32 derivatives, four downloads at once |
| Visible shell history | Last 128 lines |

Timers depend on browser scheduling. These are operation and transport bounds,
**not a hard aggregate memory or CPU reservation**. Wasm memory growth, QuickJS
allocations, and canonical ABI string decoding can allocate before a broker
limit is checked. A guest can still cause resource exhaustion; Worker isolation
does not by itself guarantee browser availability.

## Verification

```sh
pnpm install:browsers  # if browser binaries are not installed
pnpm test
```

Measured on 2026-10-30: **13 Node checks and 60 browser checks passed**, with
20 scenarios each in Chromium, Firefox, and WebKit. No skipped tests or retries.
The matrix used Playwright 1.64.1, bundled Chromium revision 1248, bundled WebKit
revision 2370, and installed Firefox 159.0 through the `moz-firefox` channel.
WebKit here is Playwright's browser, not a test of the installed Safari app.

Coverage includes real compiled notes execution, independent stores, read-only
denial, missing/forbidden declarations, actual network-import refusal, tampered
component/glue/core bytes, effects during startup, declaration mutation,
revocation during delayed I/O, queued output after removal, stale handles,
oversized strings, duplicate requests, pending-call and output floods, spinning
guests, direct Worker CSP probes, and desktop/mobile layout.

The Firefox channel follows the existing `jco-worker-csp` experiment's workaround
for bundled Firefox on this Mac. Other platforms default to the bundled browser.
Set `PW_FIREFOX_CHANNEL=bundled` to explicitly use it.

`pnpm test:unit` and `pnpm test:browser` run individual suites after a build.
`pnpm preflight` checks tooling availability only. The test server uses a 40 ms
broker delay to exercise revocation during I/O; the normal demo has no such delay.

One concrete browser finding: with `worker-src 'none'`, Firefox and WebKit
refused a static module dependency of the Worker entry. The build now combines
the trusted policy helpers and Worker adapter into a self-contained entry.
Verified blob bindings still load, and direct child-Worker probes remain blocked.
The loader also bounds concurrent downloads; an earlier unbounded batch produced
a fixture download timeout during parallel Chromium tests.

## What this teaches us

| System | Contribution to this experiment | Boundary that remains |
| --- | --- | --- |
| Wanix | Familiar element nesting and lifecycle make capability requests legible. | Declaration syntax alone does not establish namespace isolation or authority. |
| Components / WIT / jco | A real portable artifact and an explicit typed import boundary. | Binding, authorization, asynchronous transport, revocation, and distribution are host responsibilities. |
| seedkernel | Confined JavaScript and refusing effects before activation are useful principles. | This does not port its ABI, scheduler, filesystem, or application ecosystem; seedrelay and seedstore are outside this slice. |
| washe | A stated posture can select a concrete admission and enforcement plan. | Only one small posture is implemented; arbitrary posture translation and formal verification remain open work. |

The experiment supports using the declarative model for this loading layer.
The key step is compiling the declaration into a fixed set of broker bindings
that every effect must pass through. A broader port of seedkernel is not needed
to establish that path. Existing applications still need their host APIs adapted
to the chosen WIT contract.

## Trust and remaining scope

The page, declaration authoring environment, host policy, build catalog, compiler,
generated glue, Worker adapter, broker, and browser are trusted. Guest code is
untrusted. This is not an HTML sanitizer or a sandbox for arbitrary native
JavaScript loaded directly into a Worker.

The catalog binds known build artifacts together; it does not authenticate a
publisher or defend against a compromised origin that can replace the catalog
and trusted host code. Arbitrary uploaded components, signatures, remote
registries, persistence, networking grants, inherited namespaces, live grant
reconciliation, full washe integration, and Lean proofs are deferred.

The native Worker still has IndexedDB and BroadcastChannel. They are absent from
the guest because of the Wasm/QuickJS boundary, not because CSP removes those APIs.
No broad security proof follows from this finite test suite.

An external durable store would require another experiment: cancellation and
transaction semantics must preserve the intended revocation rule across an
asynchronous commit. The immediate in-memory commit here makes that rule precise
and testable without pretending it automatically holds for remote services.

## Code map

- [guest/notes.js](guest/notes.js) and [wit/notes.wit](wit/notes.wit): guest and ABI.
- [scripts/build.mjs](scripts/build.mjs): real component compilation and catalog.
- [src/elements.js](src/elements.js): declaration parsing and lifecycle.
- [src/policy.js](src/policy.js): admission rules and budgets.
- [src/loader.js](src/loader.js): byte verification, sessions, and watchdogs.
- [src/worker.js](src/worker.js): trusted adapter around the untrusted component.
- [src/broker.js](src/broker.js): grant enforcement and private store ownership.
- [tests/sandbox.spec.mjs](tests/sandbox.spec.mjs): browser acceptance scenarios.
- [PROMPT.md](PROMPT.md): experiment contract and research context.
