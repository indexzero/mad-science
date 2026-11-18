# seedpod — Measured findings

Facts established by running something or reading the pinned source, not by reasoning from
docs. Each one shaped a control, and each has a test that fails if it stops being true. Read this
before relaxing any check in `actions/` or `workflows/release.yml`.

The method, borrowed from `bare-workflow`: **measure, don't reason** — two of the original
design's "fails closed" claims turned out to be wrong when measured; **assert on records, not
logs**; and **every security test needs a negative control**, or a broken harness passes it.

Versions: pear-ci 0.1.2, corestore 7.16.1, hyperdrive 13.3.4 (the pear-publish lockfile),
bare-build 1.0.4, pear-build 1.2.0.

## Genesis over an existing drive never yields a correct drive

The original RR-3 said a missing snapshot "degrades to a full re-stage, never a wrong drive". It
is the opposite.

pear-ci's `_open()` uses the snapshot as its ONLY catch-up instruction: for each core it lists, it
waits until the fresh local store has replicated up to that length before writing. With no
snapshot it waits for nothing and appends from length 0 — a second history signed by the same
key. What follows is a race between the swarm connecting and the mirror writing. Measured
outcomes over repeated runs:

- **Most often:** pear-ci reports success, and a fresh reader gets the **old** bytes under the
  new entry (the blobs core diverged at offsets the seeder already held).
- hypercore logs `conflict detected`, persists `frozen = true` on the core and closes every
  session with "Two conflicting signatures exist" — the drive stops being served.
- pear-ci throws partway through.

Not once did it serve what was staged. So seedpod never takes the genesis path implicitly: no
attested stage record for the drive ⇒ refuse, unless `genesis-tag` names exactly this tag.

Tests: `test/pear-ci.test.js` — "genesis over an existing drive never serves what was staged",
plus its negative control "with the snapshot carried forward, a reader gets what was staged".

## A stale snapshot is refused — when a seeder holds the newer state

Resuming from an older snapshot than the network's head: `_open()` replicates from the seeder,
the core's length jumps past the snapshot's, and pear-ci throws `length (N) is higher than length
in snapshot.json`. That fails closed, but only because a peer had the newer state. It is why the
head is chosen by **greatest attested length**, not by semver: the old rule sent a hotfix
`v1.2.4` published after `v1.3.0` to `v1.2.3`'s snapshot.

Tests: `test/pear-ci.test.js` — "a stale snapshot is refused when the network is ahead of it";
`test/steps.test.js` — "a hotfix resumes from the drive head, not the semver predecessor".

## pear-ci waits for a peer at both ends, forever

`_open()` polls `core.length < snapshotLength` every 20 ms with no timeout; `stage()` polls
`remoteContiguousLength < length` the same way. With nothing seeding, a CI job sits until
GitHub's six-hour limit, silently. `stage.js` races both against `stage-timeout-minutes` and
names the cause.

Test: `test/stage.test.js` — "with nothing seeding it times out with the diagnosis and writes no
result".

## The drive link is a pure function of (key, namespace), computable offline

`new Hyperdrive(new Corestore(tmp, { primaryKey, unsafe: true }).namespace(name)).core.id` —
pear-ci's own construction — with no swarm. `derive-link.js` does exactly this, so the link is
checked against the binaries' `upgrade` field **before** the network is touched.

Test: `test/pear-ci.test.js` — "derive-link computes, offline, the exact link pear-ci stages to".

## The old stdout scrape could never match

pear-ci's CLI prints `console.log('starting stage for key ', id)` — two spaces before the key. The
old `sed` captured `[0-9A-Za-z]*` after one space, matching the empty string, so every run failed
**after** staging had already moved the drive and **before** the snapshot was saved. Reproduced
against the real log line. Replaced by reading `ci.drive.core.id` and `stage()`'s return value in
`stage.js`.

## The drive records `executable` from the source file's mode

Localdrive → Hyperdrive mirroring sets `executable` from the file mode, and nothing downstream
restores it. `upload-artifact` and `gh release download` do not preserve modes, so seedpod sets
0755 explicitly in `assemble`, carries it in a tar, and the seed plane refuses a non-win32 binary
without +x.

Tests: `test/pear-ci.test.js` — "the drive records executable from the source file mode";
`test/steps.test.js` — "refuses a deployment whose binary lost its execute bit".

## bare-build: `--out` is a directory, and `--linked` does not exist

From bare-build 1.0.4's source: `--standalone` writes `<out>/<toIdentifier(name)>` (`.exe` on
win32), where `toIdentifier` lowercases and hyphenates. Without `--standalone` it produces an
AppDir / `.app` / MSIX directory. There is no `--linked` flag — paparam bails with `UNKNOWN_FLAG`,
so the original build step could not have succeeded.

## darwin-arm64 must be built on macOS

bare-build's `apple/sign.js` re-signs ad-hoc **only** when `os.platform() === 'darwin'`. Injecting
the bundle invalidates the arm64 runtime's signature, and Apple Silicon refuses an arm64 Mach-O
without a valid one. Built on Linux it is a file that will never execute (bare-workflow verified
the stale `LC_CODE_SIGNATURE` by parsing load commands). darwin-x64's runtime carries no signature
to break, so it cross-builds. The build matrix routes darwin-arm64 to `macos-15` and asserts
`codesign --verify --strict`.

## pear-build's layout, and the name invariant

From pear-build 1.2.0: it copies `package.json` (and `pear.json`) **verbatim** to the root and
mirrors each app to `by-arch/<host>/app/<basename>`, refusing unless basename-minus-extension
equals `productName ?? name`. pear's updater fetches `/by-arch/<host>/app/<productName ?? name>`.
bare-build names its output `toIdentifier(productName ?? name)`. So a name that is not already
lowercase-and-hyphens builds one filename while the updater asks for another — green CI, "update
not found" in the field. `build-binaries` refuses such a name.

## Nothing in the Bare toolchain needs an install script

pear-ci's 107-package tree has no `hasInstallScript` entry; bare-workflow installs bare-build
with `--ignore-scripts`. So every seedpod install is `npm ci --ignore-scripts` from a lockfile, at
no cost.

## Attestation verifies a digest, not a release

`gh attestation verify --repo --signer-workflow` passes for any file this workflow has EVER
attested. An older release's binary or `seedpod.json`, swapped onto a newer Release, verifies.
What rejects it is seedpod's binding: `seedpod.json` must name this tag and commit, and every
binary must match its digest there.

Tests: `test/steps.test.js` — "refuses an OLDER release binary swapped in, though validly
attested"; "refuses another release's seedpod.json, though validly attested". The `gh` stub
implements sigstore's digest-only semantics, so these exercise the real attack.

## The tests are not vacuous

Mutation-checked when written: deleting the tag binding, the execute-bit check, or the genesis
gate from `actions/pear-publish/action.yml` each makes its test fail.
