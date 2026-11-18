# seedpod

**seedpod** is a set of GitHub Actions that publishes runtime binaries to a
`pear://` drive from a GitHub Release.

Each Release is the binary's trust anchor. The drive carries the exact source
coordinates — a `git` URI with the commit sha — so a consumer can check what
they received against the Release that authorized it.

Use seedpod if you publish Pear binaries from CI and do not want the drive's
write key living in a job that runs your project code. If you do not publish to
Pear, this is not for you.

## Why it exists

The documented Pear CI path holds three risks in one job. It grants `contents:
write`. It commits generated state back to `main`. It puts the drive's write key
in the same job that runs your code. That is the colocated-authority shape
behind the TanStack compromise; `docs/THREAT.MODEL.md` traces the chain.

seedpod removes the shape by removing its cause: no state flows backward into
git. Pear staging needs two persistent things — a 32-byte Corestore identity key
and an incremental-sync snapshot. Neither needs to live in the repo. The key
lives in a protection-ruled GitHub Environment, read only by a job that never
runs your code. The snapshot rides the Release as an asset. With no state going
back to git, the repo-write permission disappears, and authority splits per job
so that **no job holds both repo-write (`contents: write`) and drive-write (the
primary key)**.

It is one release-triggered workflow. Its eight jobs form two authority planes.

The **build plane** checks out the tag's resolved commit under `contents: read`
with no publish secrets. It builds each host on a runner that can produce a
binary that actually runs there — darwin-arm64 on macOS, where it can be signed —
from the project's lockfile with install scripts disabled. It assembles the exact
tree the drive will hold (`deployment.tar`, with the execute bit set and
`seedpod.json` at its root), covers everything with a sigstore attestation, and
hands it to a code-free job that attaches it to the Release.

The **seed plane** never checks out your code. It verifies the deployment is
*this* release's — not just attested, but bound to this tag and commit. It
derives the drive link offline from the key and refuses unless it equals the
`upgrade` link compiled into the binaries. It resumes from the drive's head: the
attested stage record with the greatest length, never an implicit fresh start,
because staging from empty over an existing drive corrupts it while reporting
success. It stages with a lockfile-pinned `pear-ci`, bounded by a timeout, and
hands a stage record to code-free, key-free jobs that attest and attach it.

`docs/THREAT.MODEL.md` maps each hazard to its control; `docs/TRUST.ANCHORS.md`
gives the schemas and the consumer verify commands; `docs/MEASURED.md` records
the behaviours those controls rest on, each with the test that re-measures it.

## The trust story, in one sentence

> The drive carries its git sha and its Release; the attestations bind them to
> the bytes and to the drive's length; go check.

## Consumer quickstart

1. **Prepare `package.json`:** commit a lockfile, keep `name` lowercase-and-hyphens,
   and set `"upgrade"` to the drive link from the key ceremony. See
   [`docs/OPERATIONS.md`](docs/OPERATIONS.md) § Project requirements.
2. **Create the `pear-publish` Environment** with the `PEAR_PRIMARY_KEY` secret
   (64 hex chars) and a deployment policy restricting it to `v*` tags.
3. **Start a seeder** for the drive (`pear seed pear://<link>`). Staging cannot
   complete without one.
4. **Add the release workflow.** Copy [`examples/consumer-release.yml`](examples/consumer-release.yml)
   to `.github/workflows/release.yml`.
5. **First release only:** set the variable `SEEDPOD_GENESIS_TAG` to its tag,
   publish, then delete the variable.
6. **Publish Releases** with a human account, a PAT, or a GitHub App — the
   default `GITHUB_TOKEN` does **not** fire `release:` workflows.
7. **Consumers install** with `npx pear-install pear://<key>` (Pear v3 CLI also
   exposes it as `pear install`) and can verify what they received — the
   commands are in [`docs/TRUST.ANCHORS.md`](docs/TRUST.ANCHORS.md).

## Layout

```
seedpod/
  README.md                    this file
  docs/
    THREAT.MODEL.md            hazards ⇄ controls, incl. residual risks
    TRUST.ANCHORS.md           Release⇔version⇔drive; seedpod.json + stage.json; verify commands
    OPERATIONS.md              requirements, key ceremony, genesis, seeder, head rule, recovery
    MEASURED.md                behaviours established by measurement, and the tests that hold them
  actions/
    build-binaries/action.yml  composite — build + verify one host binary from the lockfile
    release-assets/action.yml  composite — the ONLY steps under contents:write
    pear-publish/              composite — the seed plane; stage only, NO upload
      action.yml
      package.json + lock      the seed plane's entire toolchain (pear-ci, corestore, hyperdrive)
      derive-link.js           the drive link from key + namespace, offline
      stage.js                 pear-ci via its library: key off argv, bounded wait, no scraping
  workflows/
    release.yml                the single reusable workflow (release + workflow_call)
    lint.yml                   actionlint + shellcheck + zizmor (PR-triggered)
    test.yml                   test/ (PR-triggered)
  test/                        pear-ci measured on a local testnet; the workflow's run: blocks executed
  examples/
    consumer-release.yml       what a consuming repo pastes
```

## Pin conventions

- **Third-party actions** are SHA-pinned with a trailing `# vX.Y.Z` comment,
  e.g. `actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2`. A
  rewritten tag cannot move a pinned consumer; Dependabot/Renovate maintain the
  single pin.
- **seedpod's own actions and workflow** are referenced as
  `OWNER/seedpod/actions/<name>@SEEDPOD_PIN_SHA # seedpod vv0.1.0` (and
  `OWNER/seedpod/.github/workflows/release.yml@SEEDPOD_PIN_SHA` for the reusable
  workflow). `OWNER` and `SEEDPOD_PIN_SHA` are **named placeholders**: the
  standalone `OWNER/seedpod` repository does not exist yet. When it is cut,
  replace `OWNER` with the org and
  `SEEDPOD_PIN_SHA` with the release commit sha, keeping the `# seedpod vv0.1.0`
  comment. Reusable workflows must live under `.github/workflows/` in that repo
  — the files here under `workflows/` are the reference sources for that path.
- **Top-level `permissions: {}`** on every workflow; each job re-grants exactly
  what it needs. `persist-credentials: false` on every checkout. `harden-runner`
  egress is `block` + allow-list everywhere except the two jobs that speak P2P:
  `stage` (see THREAT.MODEL.md RR-2) and `test.yml`'s local-testnet job, which
  holds no secrets.
- **npm dependencies** are pinned by committed lockfiles — the project's in the
  build plane, `actions/pear-publish/package-lock.json` in the seed plane,
  `test/package-lock.json` for the tests — and always installed with
  `npm ci --ignore-scripts`. Bumping pear-ci means regenerating the seed plane's
  lockfile and letting `test.yml` re-measure it.
