# Washe component usage: four conceptual explorations

**Design sketches, not an implemented API.** These explore how the existing
washe command catalog could be authored with Web Components and JSX. Artifact
URLs, tags, and helpers below are proposals; the current farnsworthbox experiment
implements only its small notes sandbox.

The starting answer to “what is the declaration for everything in
`src/commands`?” is: **a catalog of invocable commands, their presentation
contracts, and the capabilities they request.**

Installing a command definition should not run it. A command invocation creates
an execution instance; a layer can remain alive after invocation until it closes.
The catalog, the instance, and the visible layer are related objects with
different lifetimes.

That distinction gives us room to keep the declaration pleasant without
pretending every command is the same kind of sandbox.

## What the current code asks the syntax to express

The inspected registry contains 23 stdio commands and eight layer commands.
There is also `miss`, mounted directly by the router and deliberately absent
from the command registry. `themes` lives under `settheme/picker.ts`, so a
directory-per-command view misses both details.

A few existing behaviors are especially useful design tests:

- `whoami` is a stdio command **and** a URL destination. Addressability does
  not make it a layer or stop it from participating in a pipe.
- `cat` emits literal text; `mdcat` reads the same content but marks terminal
  output as Markdown. Presentation metadata should not change the bytes moving
  between pipe stages.
- `illuminate` is both a routed reader and a pipe sink. `less` and `more`
  are layer sinks too. A sink owns a view; it cannot be an intermediate pipe stage.
- `history` reads history across tabs and fills the prompt. Filling the prompt
  is distinct from executing its contents.
- `settheme`, `setfont`, and `ambient` affect shared shell state, not a
  private guest store. `savenv` persists the environment separately from
  changing its current values.
- `bootsplash` has a layer lifetime without a navigable URL. `miss` has a
  router-owned lifetime without being a discoverable command.
- Completion, help, redirects, and route existence are already command metadata.
  They should remain available without executing the command body.

The current `WasheIO` and `LayerContext` also contain functions, subscriptions,
and rendering references. A new declaration can describe narrower replacements,
but it cannot make those existing objects portable over postMessage by itself.

**Notation for the sketches:** code fences use JSX, so custom elements can be
self-closing. In literal HTML they need explicit closing tags. The examples
emphasize meaningful differences in authority; they are not complete dependency
manifests for porting the existing implementations.

Common meanings throughout:

- `posture="confined"` requests an enforcement profile. The host must be able
  to honor it or refuse the load.
- A capability child is a request, not self-issued authority. Resource names
  such as `site.posts` resolve through a host-controlled binding registry.
- `<washe-stdio />` requests only this invocation's standard streams.
- `<washe-layer renderer="cells" />` requests an owned view lease: a bounded
  drawing target, its viewport, its title, and the ability to close that view.
  It does not expose the kernel's buffer or other layers.
- Grants are fixed for an admitted instance. Editing a definition requires
  re-admission; ordinary UI rerenders must not silently widen permissions.

## 1. The command is the component

The most direct reading: “Here is a command; here is what it needs.”

```jsx
<washe-shell policy="personal">
  <washe-command
    name="cat"
    src="./cat.component.wasm"
    kind="stdio"
    posture="confined"
    content-type="text/plain"
  >
    <washe-stdio />
    <washe-content from="site.posts" access="read" />
    <washe-completion for="argument" source="site.post-paths" />
  </washe-command>

  <washe-command
    name="history"
    src="./history.component.wasm"
    kind="layer"
    posture="confined"
  >
    <washe-route path="/history" />
    <washe-layer renderer="cells" />
    <washe-input events="key" scope="focused-layer" />
    <washe-history from="shell.history" access="read" />
    <washe-prompt access="fill" />
  </washe-command>

  <washe-command
    name="pbcopy"
    src="./pbcopy.component.wasm"
    kind="stdio"
    posture="confined"
  >
    <washe-stdio />
    <washe-clipboard access="write" />
  </washe-command>
</washe-shell>
```

This reads much like a form: each child contributes one explicit part of the
command's contract. The “submit” action is invocation by the shell.

`history` is a useful example because the declaration can say something more
precise than “this command is trusted”: it may inspect history and prepare a
line for the human to run. It receives no general command-execution capability.

The same shape accommodates a pipeable destination:

```jsx
<washe-command
  name="whoami"
  src="./whoami.component.wasm"
  kind="stdio"
  posture="confined"
>
  <washe-route path="/whoami" />
  <washe-stdio />
  <washe-output target="scrollback" presentation="responsive-markdown" />
</washe-command>
```

The route says how the host reaches this command. It grants no outbound
navigation authority. In a pipeline the responsive output contract must retain
washe's existing text behavior; it does not acquire a screen just because it has
a route.

**What feels good:** the command's permissions are visible where the command is
declared. An AI editor can make a small, reviewable change: add clipboard write
to one command, rather than edit a global trust tier. A developer can begin with
one element and understand the whole definition.

**What gets awkward:** repeating the same view, input, content, and navigation
bindings across many commands. `washe-command` also risks becoming an overloaded
element that handles catalog metadata, admission, invocation, and presentation.

**Design bet:** keep this as the simplest authoring form. Let the implementation
lower it to a separate command definition and sandbox recipe; do not make its
DOM connection start a Worker.

## 2. The shell provides resources; commands bind to them

This asks a different question first: “What can this shell offer, and which
commands have been connected to each resource?”

```jsx
<washe-shell policy="personal">
  <washe-resources>
    <washe-content id="post-bodies" from="site.posts" access="read" />
    <washe-content id="post-index" from="site.posts" access="list" />
    <washe-navigation id="post-links" within="site.post-routes" />
  </washe-resources>

  <washe-command name="cat" src="./cat.component.wasm"
                 kind="stdio" posture="confined">
    <washe-stdio />
    <washe-use import="content" resource="post-bodies" />
  </washe-command>

  <washe-command name="ls" src="./ls.component.wasm"
                 kind="stdio" posture="confined">
    <washe-stdio />
    <washe-use import="catalog" resource="post-index" />
  </washe-command>

  <washe-command name="recent" src="./recent.component.wasm"
                 kind="layer" posture="confined">
    <washe-route path="/recent" />
    <washe-layer renderer="cells" />
    <washe-input events="key pointer" scope="focused-layer" />
    <washe-use import="catalog" resource="post-index" />
    <washe-use import="navigation" resource="post-links" />
  </washe-command>
</washe-shell>
```

The important distinction is between listing the corpus and reading its bodies.
The actual `ls` walks a route namespace; it is not a general filesystem reader.
The syntax can preserve that narrower authority.

This has the feel of React providers combined with explicit dependency injection.
However, resource availability must **not** mean automatic inheritance:
`recent` cannot read post bodies simply because `post-bodies` is nearby in the
DOM. Its explicit bindings determine what reaches its imports.

`import="content"` is a guest-facing slot name. `resource="post-bodies"` is
the host's chosen implementation. Those roles need not use the same name, which
lets the same component run against different host providers.

**What feels good:** wiring is inspectable as a graph. One can replace a provider
without rewriting commands, share a published corpus deliberately, or bind a
guest to a restricted subset. The shape is close to Wanix mounts.

**What gets awkward:** the reader must follow references to understand a command.
An innocent-looking provider edit can affect many command definitions. A
React-Context-style “everything below this provider gets access” would make
authority much harder to see.

**Rules this design needs:** resource references resolve in a defined shell
scope, not through arbitrary DOM selectors. Bindings can narrow a provider;
they cannot broaden it. Resource ownership and sharing must be explicit:
sharing a read-only corpus is different from accidentally sharing every
instance's notes store. A view provider must allocate a fresh lease per
invocation, rather than hand multiple commands the same drawing surface.

This is the strongest candidate when there are enough commands to make repeated
bindings painful.

## 3. A command is an inert recipe for a sandbox

This keeps the experiment's existing `<washe-sandbox>` vocabulary and makes
the distinction between installation and execution visible in ordinary markup.

```jsx
<washe-command name="illuminate" kind="layer" pipe="sink">
  <washe-route pattern="/w/:series/:monotonic" />
  <washe-help usage="illuminate <post>" />

  <template>
    <washe-sandbox src="./illuminate.component.wasm" posture="confined">
      <washe-stdin />
      <washe-content from="site.posts" access="read" />
      <washe-assets from="site.post-assets" access="read" />
      <washe-layer renderer="cells" />
      <washe-input events="key pointer paste" scope="focused-layer" />
      <washe-navigation within="site.post-routes" />
    </washe-sandbox>
  </template>
</washe-command>

<washe-command name="less" kind="layer" pipe="sink">
  <template>
    <washe-sandbox src="./pager.component.wasm" posture="confined">
      <washe-stdin />
      <washe-layer renderer="cells" />
      <washe-input events="key" scope="focused-layer" />
    </washe-sandbox>
  </template>
</washe-command>
```

The catalog contains templates. The host clones a template into its execution
area when a command is invoked, binds invocation data, then admits the resulting
sandbox. An unopened command has no live guest and no granted capabilities.

The actual numeric constraint in illuminate's route and its aliases/redirects
would remain part of its route metadata; the shortened pattern above is a
syntax sketch, not a proposed change to its address space.

The lifecycle has a satisfying correspondence:

| Declaration or action | Meaning |
| --- | --- |
| Install `washe-command` | Register the verb, help, routes, and recipe |
| Invoke a stdio command | Create an instance for that execution |
| Invoke a layer command | Create an instance with a view lifetime |
| Pipe into a sink | Pass invocation input and mount its view without inventing a URL |
| Close the view or cancel the invocation | Revoke the instance's bindings |
| Remove the command definition | Unregister it and revoke instances it owns |

The host associates an instance with its definition by identity, not by trusting
an instance-provided command name. A future policy for keeping an already running
instance after unregistering could be explicit; the default here is revocation.

`less` makes the value of this form obvious: it can display piped text without
being given post access, clipboard access, history, or arbitrary navigation.
Its view lease includes closing itself and returning control to its caller.

**What feels good:** the syntax explains *when* authority exists. It extends
farnsworthbox directly, supports multiple simultaneous invocations, and uses
the browser's familiar inert-template idea instead of “one Worker per registered
command.”

**What gets awkward:** more nesting. The catalog still needs a metadata format
so it can inspect help and routes without instantiating a guest. A React facade
may be preferable for everyday authors, with this as its inspectable output.

**The real implementation question exposed by this syntax:** what does a
`cells` view import actually do? Existing `Layer.draw` receives an
`OpentuiBuffer`, an opentui export object, and callbacks into host code.
The proposed lease needs a serializable drawing/input protocol, a supported
rendering arrangement, and a measured performance budget. `emitView`'s retained
render closure needs a corresponding decision too: host-rendered data, or a
guest kept alive for layout requests. An attractive tag cannot make either
problem disappear.

## 4. Composition is itself a command

This explores washe's other strength: many commands could be declarations of
composition, without introducing another executable component.

Here the uppercase JSX components are proposed authoring helpers that lower to
a declarative Web Component/manifest representation. The expressions are evaluated
by trusted authoring/build code. A shared untrusted recipe is the resulting data,
not JavaScript handed to the host to evaluate.

```jsx
<Washe.Command name="read" parameters={["post"]} posture="confined">
  <Washe.Pipeline>
    <Washe.Invoke
      command="cat"
      argv={[param("post")]}
      uses={["post-bodies"]}
    />
    <Washe.Invoke
      command="illuminate"
      input="stdin"
      uses={[
        "post-index",
        "post-assets",
        "reader-view",
        "focused-input",
        "post-links"
      ]}
    />
  </Washe.Pipeline>
</Washe.Command>
```

`read w/3/000` describes the same useful composition as
`cat w/3/000 | illuminate`. The final stage determines that this invocation
becomes a layer sink. Standard streams are connected by the pipeline rather
than passed around as global shell objects.

`param("post")` produces a structured parameter reference. It is not string
interpolation into a shell program, and it does not mean `eval`. The runtime
constructs an argv array, retaining the boundary between argument data and syntax.

The resource names refer to host-published bindings as in exploration 2;
`reader-view` denotes a fresh view lease, not a shared canvas. Each stage states
its own dependencies. The pipeline connects **data**, not a union of capabilities:
the reader does not inherit the source's post-body access.

A literal Web Component representation could preserve the same distinction:

```jsx
<washe-command name="read" posture="confined">
  <washe-parameter name="post" />
  <washe-pipeline>
    <washe-invoke command="cat" uses="post-bodies">
      <washe-argument from="post" />
    </washe-invoke>
    <washe-invoke command="illuminate" input="stdin"
                  uses="post-index post-assets reader-view focused-input post-links" />
  </washe-pipeline>
</washe-command>
```

A clipboard variant is a visible change to the dependency graph:

```jsx
<Washe.Command name="clipread" posture="confined">
  <Washe.Pipeline>
    <Washe.Invoke command="pbpaste" uses={["clipboard-read"]} />
    <Washe.Invoke command="illuminate" input="stdin"
                 uses={["post-index", "post-assets", "reader-view",
                        "focused-input", "post-links"]} />
  </Washe.Pipeline>
</Washe.Command>
```

The browser's own clipboard authorization still applies. A declarative
`clipboard-read` binding is not a way to manufacture user activation or dismiss
a permission prompt. The current clipboard commands deliberately allow a prompt
to remain pending; farnsworthbox's short notes-command watchdog cannot simply
be reused as the complete lifecycle policy for them.

**What feels good:** this looks like composition in JSX and feels like a shell.
It provides a plausible sharing format for commands whose behavior is a recipe
over already available operations. The same plan could back a typed pipeline,
a page declaration, and a saved command.

**What gets awkward:** calling a trusted command must not become a way around
the caller's posture. `settheme` cannot use its own full first-party authority
on behalf of any recipe that names it. Each invoked implementation must respect
the bounded context supplied for that call, or be unavailable to that recipe.

The current imported helpers in commands do not all meet that constraint.
Likewise, a stdin-only reader mode would need a defined import contract; an
`input="stdin"` label alone cannot remove whatever host services its binary
requires. The sketch proposes that narrower contract, not an automatic adapter.

The admission rule is: each stage's required bindings must fit its requested
bindings, the callee's permitted interface, and the caller's effective policy.
A missing required grant refuses the stage/plan. It does not trigger a silent
fallback to the trusted host implementation.

## Where the existing commands land

This is a coverage map of the current command entries, not a claim that their
transitive dependencies have already been reduced to these capabilities.
Common invocation streams, presentation helpers, and lifecycle machinery are
omitted from the third column to keep the meaningful differences visible.

| Current commands | Declaration role | Authority worth making explicit |
| --- | --- | --- |
| `echo`, `uname` | Simple stdio programs | Invocation data/output; uname's current identity strings can be supplied as data |
| `cat`, `mdcat` | Content producers | Post bodies and path completion; literal vs Markdown terminal output |
| `ls` | Catalog listing | Route/corpus metadata, not arbitrary filesystem reads |
| `where`, `cmds` | Discovery presenters | Read command metadata; completion and curated navigation-list contributions |
| `welcome`, `whoami` | Addressable stdio presenters | Responsive output; welcome also uses foreground reveal |
| `wordflow` | Stdio presentation transform | Piped input and reveal of its own output |
| `clear` | Shell operation | Clear scrollback and request the shell's home route |
| `env` | Environment inspection | Read variables |
| `export`, `unset` | Environment mutation | Write/remove variables, with the existing cross-tab consequences stated |
| `alias`, `unalias` | Shell configuration | Read/write aliases; defining an alias must not authorize its eventual expansion |
| `set` | Shell configuration | Read/write options |
| `savenv` | Persistence operation | Persist an environment snapshot; separate from editing it |
| `ambient` | Shared setting operation | Choose ambient effect/color and publish the setting |
| `setfont` | Shared setting operation | Select/load an allowed font, guard against stale completion, publish the choice |
| `settheme` | Shared setting operation | Select/import validated same-site theme data, cache/publish it, open the picker |
| `pbpaste`, `pbcopy` | Clipboard source / consumer | Clipboard read vs write, browser authorization, invocation-owned waiting |
| `recent`, `anthology` | Routed picker layers | Corpus metadata, owned view/input, selection state, scoped navigation |
| `themes` | Routed preview layer | Theme preview/commit and reacting to shared changes, with explicit ownership |
| `history` | Routed history layer | Read cross-tab history and fill the prompt, without submitting it |
| `illuminate` | Routed reader and pipe sink | Content/assets/metadata, owned rendering/input, scoped links, reader preferences |
| `less`, `more` | Layer pipe sinks | Input text and owned view/input; close back to the caller |
| `bootsplash` | Transient layer | Boot assets/fonts, local selection history, motion preferences, frame lifetime |
| `miss` | Router fallback layer | Missing-path data and its owned view; absent from normal command discovery |

A declaration need not claim that all of these are Wasm guests on day one.
Preinstalled host implementations could have an explicit registration form:

```jsx
<washe-host-command name="export" implementation="shell.export" />
<washe-host-command name="savenv" implementation="shell.save-environment" />
<washe-fallback event="route-miss" implementation="shell.miss" />
```

Those names select implementations already installed by the host. A third-party
manifest cannot make arbitrary code trusted by choosing `washe-host-command`
or `trust="trusted"`. In-realm implementations with ambient imports remain
trusted code; a list of desired capabilities does not retroactively isolate them.

## The JSX ergonomics I would preserve

**Discoverability is not authority.** Keep `name`, help, routes, content type,
and command-list grouping separate from requested grants. The existing
`Scope` classifications should not quietly become a permission shortcut.

**Local ownership should read locally.** “My output,” “my view,” and “my focused
input” are useful small bundles. “The entire LayerContext” is not. Shared
settings, environment persistence, history, clipboard, and navigation deserve
visible names rather than hiding in a general `shell` capability.

**Mounting a catalog should be cheap.** Help and completion metadata should not
launch all installed commands. An effectful or dynamic completion implementation
would need its own constrained execution path.

**Keep readable syntax and precise meaning.** `from` identifies a provider;
`access` identifies permitted operations; `target` identifies an output
destination. Avoid a second mini-language of encoded URLs or a giant
`capabilities="..." ` string when resource-specific children can say the same
thing plainly. The short `uses` lists above reference already defined bindings.

**Keep the enforcement plan inspectable.** For any admitted invocation, a
developer should be able to see the resolved artifact, posture, bindings,
budgets, and lifetime owner. AI can author a compact declaration, but its
expanded meaning should be available without asking an AI to explain it.

**Composition exposes information flow; it does not prove it harmless.** A
command that can read private data and use an outbound channel may move that
data through the channel. WIT and a pretty declaration do not establish semantic
non-exfiltration. The policy can make that combination visible and govern it;
stronger guarantees need a more specific model.

My present preference is **exploration 1 as the everyday authoring form, with
exploration 3 as its explicit runtime meaning**. Exploration 2 provides named
bindings when repetition becomes real. Exploration 4 deserves to remain a
first-class alternative to adding executable guests.

The next conceptual test would be to express just three entries under the
preferred grammar: `cat`, `history`, and `settheme`. Together they force the
design to account for content access, layer lifetime, prompt authority, shared
state, and asynchronous host work. That is more revealing than translating the
entire directory mechanically.

## Source basis

Inspected the local washe checkout on 2026-10-30 (HEAD `9c59941e`), including
the registry, command/context types, representative command implementations, and
the security model/roadmap. Current behavior above is grounded in these files;
proposed tags and capability groupings are design judgments.

Each washe path below is relative to the root of that checkout. It is not a
link, because those files are not in this repository.

- Command registry, `src/env/registry.ts`
  — stdio and layer registration, including the themes picker.
- Command and context types, `src/shell/types.ts:480`
  — streams, retained rendering callbacks, layer ownership, and route metadata.
- Command authoring guide, `docs/COMMANDS.md`
  — route/stdio independence, responsive output, and pipe sinks.
- History command, `src/commands/history/index.ts:32`
  — reading history and filling the prompt.
- Theme command, `src/commands/settheme/index.ts:67`
  — validated URL data, global application, caching, and sharing.
- Post loader, `src/commands/illuminate/post-loader.ts`
  — current direct fetches that would need a host-bound content interface.
- Miss command, `src/commands/miss/index.ts:452`
  — a command-shaped implementation outside the public registry.
- Security model, `docs/SECURITY_MODEL.md`
  and roadmap, `docs/SECURITY_ROADMAP.md`
  — intended posture versus shipped boundaries.
- [Farnsworthbox elements](src/elements.js)
  — the implemented starting point, which currently activates a connected sandbox.

