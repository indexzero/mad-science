# mad-science

mad-science is a repository of coding projects, sorted into six
stages of maturity. The stage of a project ensures it gets the rigor that
its use requires, and no more.

A [mad science project](https://charlie.dev/w/1/016) starts as a bold idea about anything, big or small. You cannot forget the idea, so the only option left is to keep thinking about it and maybe one day build it.

## Layout

Each project is one directory:

```
stage/<N>/<project>/
```

`<N>` is the stage, from 0 to 5. `<project>` is a short name in lowercase.
To see the current projects, run `ls stage/*`.

## Stages

A project moves to a stage when it meets the entrance criteria of that stage:

| Stage | Status | Entrance criteria | Purpose |
|---|---|---|---|
| 0 | Idea. Not built. | None. | Refine the idea. |
| 1 | Designed. Not built. | A sound approach, stack, and architecture, written as a PROMPT.md or an orckit. | Plan the build. |
| 2 | Tried. Nothing depends on it. | An agent can build it unattended. A machine can check Done. | Build it one time and see. |
| 3 | Used. The design can change. | The build passes its Done. I use it like my skunkworks. | Learn from use. |
| 4 | Relied on. | It has dependents, mostly me. I use it regularly. | Grow it with care. |
| 5 | Stable. | Version 1.0.0 in semver. | Maintain it. |

The stage records maturity, not importance or potential value which are stored along with other metadata in the frontmatter of the `PROMPT.md` or `orckit`

The scale of a project sets the form of its plan. If one agent can finish the
project unattended from one `PROMPT.md`, the project is a toy. All other work
needs an [orckit](https://github.com/indexzero/orckit). The orckit lets that
work finish with little or no oversight.

A stage 0 directory can hold a long `PROMPT.md`. The stage records whether the
idea is sound. It does not record how much text exists.

## Examples

Start a project at stage 0:

```sh
mkdir -p stage/0/my-idea
$EDITOR stage/0/my-idea/PROMPT.md
```

When a project meets the criteria of the next stage, move its directory:

```sh
mkdir -p stage/3
git mv stage/2/hairball stage/3/hairball
git commit -m "hairball: move to stage 3"
```

## CAVEAT EMPTOR

Nothing enforces the entrance criteria except me, yet.

The line between a toy and larger work is a human judgement, for now

## a11y-harness

ADA and WCAG 2.0 conformance is where accessibility starts, not where it
ends. This branch holds a harness that finds web controls a keyboard or
VoiceOver user cannot operate, repairs them with narrow, truthful, declarative
rules and small site scripts, and proves from outside the browser that the
keyboard path and the macOS accessibility path do what the pointer path does.
It measures installed Safari and installed Google Chrome separately and never
pools their results.

Where it stands, gate by gate, with a command and an evidence path for every
claim: [`docs/RESULTS.md`](docs/RESULTS.md). The design:
[`docs/PLAN.md`](docs/PLAN.md).

### What is here

| Path | What it is |
|---|---|
| `core/` | The remediation core: plain DOM code bundled to one script. Rule loader, exact scope matching, fail-closed apply, and the user-script loader. See [`core/README.md`](core/README.md). |
| `rules/` | Declarative rule packs and the origin allowlist. |
| `userscripts/` | Site scripts and their shared helpers. |
| `fixtures/` | An invented, play-money sportsbook: deliberately broken pages, native reference pages, and a local server with a journal. |
| `browser-adapters/` | The same core packaged as a development extension for Chrome and for Safari. |
| `app/` | A one-window `WKWebView` development shell. It holds no special permission. |
| `probe/` | `A11yProbe`, the only part that reads the accessibility tree or sends input. |
| `scripts/` | Permissions, build, verification, the action matrix, and the shell audit. |
| `docs/` | Plan, results, measured browser differences, and per-site barrier inventories. |
| `stage/1/humanish/` | Earlier research code, kept, and not part of this harness's gates. |

### Set up

You need macOS, Xcode, [XcodeGen](https://github.com/yonaskolb/XcodeGen),
Node 26, pnpm 10, Safari, and Google Chrome.

```sh
pnpm --dir core install --frozen-lockfile
pnpm --dir core run build          # core/dist/fixer.iife.js and user scripts
node scripts/assemble.mjs          # core/dist/bootstrap.json, read by all three hosts
./scripts/run.sh                   # builds and launches the development shell
```

`./scripts/run.sh --no-launch` builds everything and stops before opening the
shell.

### Permissions, granted deliberately

Check every runtime permission without opening a dialog or changing anything:

```sh
./scripts/permissions.sh --verify
```

To request missing permissions interactively, one at a time, and then verify
the result:

```sh
./scripts/permissions.sh --grant
```

Run both from the same terminal application and process context that will run
the harness, because macOS assigns consent to that responsible process. The
grant command never edits the TCC database and does not use `tccutil`; you
approve each macOS request yourself.

Only the probe needs Accessibility and Screen & System Audio Recording. The
shell, Safari, Chrome, and the extensions get neither.

Verification reuses an up-to-date cached probe. If a build is needed the
script says so and limits it to 180 seconds. Each permission and Safari check
has a 10-second deadline, so verification never waits indefinitely. Change the
limits with `PERMISSIONS_BUILD_TIMEOUT_SECONDS` and
`PERMISSIONS_PROBE_TIMEOUT_SECONDS`.

### Fixtures

```sh
node fixtures/server/server.mjs    # http://127.0.0.1:41731/
node --test fixtures/
```

The server binds `127.0.0.1` only. Its journal records the method and path of
each mock API call and nothing else. The catalog of fixtures, each with the
one barrier it has and the effect it should produce, is
`fixtures/server/catalog.mjs`. Everything in it is invented.

### Rules and site scripts

A rule is data: an exact scope (scheme, host, port, path, frame), a selector,
an exact expected match count, and a patch drawn from a short list of
attributes. The loader rejects anything else, and the core applies a rule
whole or not at all. To add one, follow "Add a rule" in
[`core/README.md`](core/README.md).

An origin that is not loopback must be listed exactly in
`rules/allowlist.json`. There are no wildcard hosts. Both extension manifests
are generated from that list.

A site script is custom JavaScript for one site, named for where it runs:

| File in `userscripts/` | Runs on |
|---|---|
| `example.com.js` | every path of `https://example.com` |
| `example.com%2fpath%2fpage.js` | exactly `https://example.com/path/page` |
| `example.com%2fevents%2f*.js` | `https://example.com/events/` and everything under it |

One scope has one spelling. The only escapes are `%3a` before a port,
`%2f` for each slash, and `%25` for a literal `%` in a path; the build
refuses any other spelling, and two files for the same scope.

It is an ES module whose default export receives
`{ document, window, report, signal }`. It runs in the isolated world, in all
three hosts, unchanged. Shared helpers live in `userscripts/lib/`. One file
names one exact host, and that host must be on the allowlist.

The intended flow for a new site: develop the script against the site in the
development shell, where each reload picks up your edits; then load the same
file through the Safari and Chrome extensions and measure each browser
separately. On the fixtures measured so far the shell's accessibility tree is
identical to Safari's, and Chrome's differs in the ways listed in
[`docs/divergences.md`](docs/divergences.md).

### Safari and Chrome

The extensions are built from the same core and the same rule data:

```sh
pnpm --dir browser-adapters install --frozen-lockfile
node browser-adapters/build.mjs --target chrome     # browser-adapters/dist/chrome
./browser-adapters/safari/build.sh                  # browser-adapters/dist/safari
```

Loading an extension is a click by the person at the browser. Nothing here
automates it, and neither browser lets a script do it.

- Chrome: [`browser-adapters/chrome/README.md`](browser-adapters/chrome/README.md).
  A dedicated profile, then Developer mode and "Load unpacked", once per
  profile.
- Safari: [`browser-adapters/safari/README.md`](browser-adapters/safari/README.md).
  "Add Temporary Extension…" in Settings > Developer, once per Safari launch,
  then access for each site.

### The probe

```sh
P=var/DerivedData/Build/Products/Debug/A11yProbe
$P browsers
$P observe --bundle com.apple.Safari --origin http://127.0.0.1:41731 --out var/capture.json
$P diff --left var/a.json --right var/b.json
$P judge --capture var/capture.json
```

`browsers`, `targets`, `observe`, `locate`, `focused`, `diff`, and `judge`
only read. They never change focus or send input. `judge` runs the action
policy over a saved capture and prints its decisions as counts, with no page
text.

`press`, `click`, `tab-to`, `key`, and `type` act on exactly one element in
one pinned application, process, window, origin, and page. Each is checked
against the action policy and the target immediately before it happens. `arm`
is the one deliberate step that brings the browser forward; `disarm` gives
focus back. To stop a run at any moment, hold Control+Option+Command or
create `var/probe-state/STOP`.

A loopback origin is a local fixture. Any other origin is a live site, and
there the probe does nothing without a reviewed policy file for that exact
origin, `rules/subjects/<host>.policy.json`. The file declares how a
signed-out page is recognised (a marker and every control its banner may
hold), which DOM classes each action class may act on, which pop-ups may be
closed and by which control, and the exact paths. A control passes only when it is one of those and
is in the state the action expects; anything that reads as a log-in,
payment, identity, consent, or bet-placing control is refused under every
action class.

### Evidence

```sh
./scripts/verify.sh --static                               # every check that needs no browser
node scripts/shell-audit.mjs                               # the shell's own controls
node scripts/matrix.mjs --browser chrome --variant native  # action matrix, one browser
node scripts/matrix.mjs --browser safari --variant native
node scripts/matrix.mjs --browser safari --variant native --channels checks  # names, states, errors, modals, live regions
node scripts/matrix.mjs --browser safari --channels guards                   # a wrong target is refused, and nothing happens
./scripts/verify.sh                                        # everything, from the permitted terminal
bash scripts/live.sh --list                                # the live steps verify.sh runs last
bash scripts/live.sh --only chrome-guards,safari-guards    # some of them
```

The full `./scripts/verify.sh` ends with `scripts/live.sh`, which drives the
shell, Safari, and a dedicated Chrome profile on loopback fixture pages, one
browser per step, and takes the pointer and keyboard for the trials that
need them. Its steps that go through an extension fail, pointing at
[`docs/HUMAN_TODO.md`](docs/HUMAN_TODO.md), until a person has loaded the
extension in that browser. It never contacts a live site: for the live
subject it checks only that each browser's recorded evidence exists
(`node scripts/subject-evidence.mjs`).

That evidence comes from one script, the only one here that sends input to a
live site, and it is never run by the verifier:

```sh
node scripts/live-subject.mjs --browser safari --dry-run   # read, judge, locate; sends nothing
node scripts/live-subject.mjs --browser safari             # the run itself
```

On one control that the site's policy file declares, it adds a selection and
removes it again, once through each of AXPress, the pointer, and the
keyboard, and captures the slip while it holds that one selection. Every
input goes through the probe. The first refusal or stop ends the run, and
only a complete run writes `var/live/<subject>/<browser>/evidence.json`.

Raw evidence goes under `var/`, which git ignores because captures hold page
text. Each browser's files are separate. The durable summaries are
[`docs/RESULTS.md`](docs/RESULTS.md),
[`docs/divergences.md`](docs/divergences.md), and one barrier inventory per
site under `docs/subjects/`, which hold counts, roles, and locators and no
page text.

### Limits

- macOS, Safari, and Chrome only. No Windows, no Firefox, no other screen
  reader.
- This is evidence about specific pages on specific browser versions. It is
  not a legal certification of conformance.
- On a live site the probe performs only the actions listed in
  [`docs/PLAN.md`](docs/PLAN.md) section 11, only on signed-out pages, and
  never a log-in, payment, or bet-placing control. If a site challenges or
  blocks a browser, or shows a dialog that asks for a log-in, an age, a
  location, or a payment, the run stops there and the dialog is left for a
  person. A sales or cookie pop-up is not a block, and is never recorded as
  one. The probe closes one only when the site's reviewed policy file names
  it and its close control, and never through an accept control; one the
  policy does not name stops the action, is reported by its structure, and
  can then be reviewed and named.
- On a live site anything the reviewed page did not have stops the action:
  a bot-check, access, location, or rate wording anywhere on the page, a
  password or other undeclared field, an undeclared frame. A pointer click is
  sent only after a hit test shows the control itself is under the pointer.
- A modal pop-up that is already up before the probe has verified the page
  signed out (at `arm`, or by an earlier action on the same origin and path
  within the last ten minutes) ends the run: the probe cannot see the
  signed-out marker behind it and will not close it. A person closes it, and
  the run is armed again.
- The probe reads a live site's policy, its run state, and the fixture
  parity record from fixed places under this repository, not from flags, and
  allows at most 12 actions per armed run and 60 a day on one site.
- Nothing here makes a browser, or input, look like anything other than what
  it is.
- Chrome builds its accessibility tree only once an assistive client asks,
  and reliably only in a visible window, so a Chrome run keeps its window in
  front.
- The extensions are development builds. They are not signed or distributed.

The frontmatter keys for importance are not yet specified and will be replaced by a manifest file over time as the schema presents itself through necessity
