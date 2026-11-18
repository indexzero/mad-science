# seedpod — Operations

Operator-facing setup and standing procedures. Everything CI needs beyond the YAML lives here: the
project requirements, the key ceremony, the Environment, the first release, the always-on seeder,
how the drive's head is found, and how to recover when something went wrong mid-stage.

## Release-actor precondition

`release: {types:[published]}` does **NOT** fire for Releases created with the default
`GITHUB_TOKEN`. Publish Releases with a **human account, a PAT, or a GitHub App** (verified
2026-07-30). A Release created by a bot using the default token silently never triggers seedpod.

## Project requirements

The build plane refuses — before producing anything — unless:

- **A lockfile is committed** (`package-lock.json` or `npm-shrinkwrap.json`). Installs are
  `npm ci --ignore-scripts`; nothing resolves at release time.
- **Each host has a build:** a `make:<host>` script writing `out/<host>/<app>[.exe]` (the
  hello-pear-bare template's convention), or `bare-build` in the lockfile, in which case seedpod
  runs `bare-build --standalone --host <host> --out out/<host> <entrypoint>`.
- **The app name is lowercase-and-hyphens.** `productName ?? name` is what pear's updater looks up;
  bare-build lowercases and hyphenates it for the filename. `MyApp` would build `my-app` while the
  updater asks for `MyApp`.
- **`version` equals the tag minus its `v`** (asserted, never rewritten).
- **`"upgrade": "pear://<link>"` is set** to the link from the key ceremony — or pass `drive-link`.
  The seed plane refuses to stage to any link but this one.

## The `pear-publish` Environment

The drive's primary key lives in exactly one place: a GitHub **Environment** named `pear-publish`,
consumed only by the `stage` job (which declares `environment: pear-publish` and never holds
`contents: write`). Environment secrets resolve in the repo where the run happens, so for
reusable-call adoption the Environment must exist in the **consumer's** repo.

Setup (Settings → Environments → New environment → `pear-publish`):

1. **Secret** `PEAR_PRIMARY_KEY` — the 64-hex Corestore identity key (see Key ceremony).
2. **Deployment branches and tags policy** — **Selected refs**, tag pattern `v*`. Only runs whose
   ref is a `v*` tag may read the key.
3. **Required reviewers** — OPTIONAL. Unattended: every qualifying Release stages automatically.
   Human-gated: `stage` pauses for approval before the key is exposed. Recommended for the first
   release and for key rotation.

### Passing the key: in-tree vs reusable-call

The key lands in exactly one job either way.

- **In-tree adoption** (you copied `release.yml` into `.github/workflows/`): `secrets.PEAR_PRIMARY_KEY`
  in `stage` resolves the Environment secret directly.
- **Reusable-call adoption** (you `uses:` seedpod's workflow): `environment:` binds env-scoped
  **vars** into a called workflow but **NOT** env-scoped **secrets** (verified 2026-07-30). The
  caller must forward it: `secrets: { PEAR_PRIMARY_KEY: ${{ secrets.PEAR_PRIMARY_KEY }} }` (see
  `examples/consumer-release.yml`).

Either way it fails closed: an empty or malformed key is refused before anything is staged.

## Key ceremony

- **Minting.** 32 bytes of cryptographic randomness, as 64 hex characters
  (`openssl rand -hex 32`). Store it ONLY as the `pear-publish` Environment secret: never
  committed, never a plain repo secret, never in a build-plane job.
- **Deriving the link — offline.** The link is a pure function of the key and the namespace
  (default: the app name). Compute it without touching the network:

  ```sh
  cd actions/pear-publish && npm ci --ignore-scripts
  read -rs PEAR_PRIMARY_KEY && export PEAR_PRIMARY_KEY   # paste; not echoed, not in history
  node derive-link.js <namespace>                         # -> pear://...
  unset PEAR_PRIMARY_KEY
  ```

  Put that link in `package.json` as `"upgrade"` and commit it **before** the first release: the
  binaries compile it in, and the seed plane checks it against the key on every run.
- **Rotation** means a **new drive** (new link). Mint a new key; derive and commit the new
  `upgrade` link; update the Environment secret; cut a Release with `SEEDPOD_GENESIS_TAG` set to
  its tag (stage records for the old drive are skipped — they name a different link). Announce the
  new link — every consumer must re-anchor. The old drive serves the old bytes until its seeder is
  torn down.
- **Compromise.** Treat a leaked key as a compromised drive: rotate as above and revoke trust in
  the old link via a Release note. The attestation store is unaffected; prior releases remain
  independently verifiable.

## The first release (genesis)

seedpod never stages a drive it has no record of, because staging from empty over a drive that
already exists corrupts it while reporting success (MEASURED.md). The first release must be
affirmed:

1. Set the repo (or `pear-publish` Environment) **variable** `SEEDPOD_GENESIS_TAG` to the first
   release's exact tag, e.g. `v1.0.0` (reusable-call: or pass `genesis-tag`).
2. Make sure the seeder is running (next section) — staging cannot complete without it.
3. Publish the Release. The step summary says `mode: genesis`.
4. **Delete `SEEDPOD_GENESIS_TAG`.** It is ignored once a stage record exists, but it should not
   outlive its purpose.

## Seeder infrastructure (required)

pear-ci waits for a peer at **both** ends of a stage: on resume it replicates the drive up to the
previous snapshot before writing, and after writing it waits until a peer holds the new blocks
(MEASURED.md). CI runners are ephemeral, so this is operator infrastructure, not a CI job:

- Run at least one **always-on seeder** (`pear seed pear://<key>`, or an equivalent long-lived
  peer) on infrastructure you control, before the first release.
- It needs only the **public** link, never the primary key. Keep it separate from the key ceremony.
- With nothing seeding, `stage` fails after `stage-timeout-minutes` (default 20) with that
  diagnosis, instead of hanging.

## Finding the drive's head

`stage` resumes from the drive's **head**, chosen as follows:

> Among all non-draft Releases carrying a `stage.json`: verify each record's attestation, require
> its `tag` to be the Release's and its `snapshot.json` to match the digest it records, skip
> records for a different link, and take the one with the **greatest length**.

Consequences worth stating:

- A hotfix `v1.2.4` published after `v1.3.0` resumes from `v1.3.0`'s state — where the drive
  actually is — not from `v1.2.3`'s.
- Re-running a release's workflow resumes from that release's own record if it already staged.
- Any record that fails verification **stops the run**; a skipped record might have been the head.
- Prereleases are never staged, so they never become a head.

## Recovery

**"stage.json on vX does not verify."** The `record-attest` job for that release failed or never
ran (`record-upload` deliberately does not wait for it, so the head is never lost). Re-run the
failed jobs of that release's workflow run; the stage record artifact is retained for 30 days.

**"no attested stage record … genesis was not affirmed."** Either this is the first release
(follow § The first release), or every record for this drive is gone or unverifiable. Do **not**
set the genesis variable on a drive that already exists. Recover the head instead (below).

**Recovering a lost head** (records lost, or a stage timed out after writing — RR-4 — so
`length … higher than … snapshot` blocks every resume). The drive's true head is on the seeder.
`snapshot.json` is a JSON array of `{key, length, namespace, name}`, one entry per core. Take the
latest surviving `snapshot.json` for this drive, set each entry's `length` to that core's current
length as reported by the seeder, and attach it — with a `stage.json` naming the corrected length
— to the latest Release by a reviewed, manual procedure, then attest it with a re-run. Treat this
as a key-ceremony-grade operation: a wrong length here is what H-13/H-14 exist to prevent.

## Standing controls checklist

- Top-level `permissions: {}`; per-job least privilege.
- Every `uses:` SHA-pinned with a `# vX.Y.Z` comment; seedpod's own refs use the `SEEDPOD_PIN_SHA`
  placeholder until the standalone repo is cut.
- `persist-credentials: false` on both checkouts (`build`, `assemble`).
- `harden-runner` `block` + allow-list everywhere except `stage` (`audit`, RR-2).
- `lint.yml`: actionlint + shellcheck + zizmor on every change. `test.yml`: the measured pear-ci
  behaviours and the workflow's own `run:` blocks, on every change to `actions/`, `test/` or
  `workflows/release.yml`.
