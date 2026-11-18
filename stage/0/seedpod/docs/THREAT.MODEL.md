# seedpod — Threat Model

Every hazard below is drawn from a verified failure mode. Three sources supplied them: the
documented holepunch `pear-ci` flow (fetched 2026-07-30); the TanStack supply-chain compromise
(fork PR → `pull_request_target` → Actions-cache poisoning → OIDC exfiltration → 84 malicious
versions across 42 packages; "no zero-days"); and the Pear-specific failures `bare-workflow`
measured, re-measured here (`docs/MEASURED.md`).

The controls live in `workflows/release.yml` and the `actions/` composites. Where seedpod is
knowingly weaker, it says so under **Residual risks** rather than hiding it.

## Hazards ⇄ controls

### Authority and supply chain

| # | Hazard (observed failure mode) | Control in seedpod | Where |
|---|---|---|---|
| H-1 | CI holds `contents: write` back to the repo and commits generated state (`ci/snapshot.json`) to `main` on every push | No job commits to any branch. The snapshot rides the Release with an attested stage record. The only `contents: write` jobs (`upload`, `record-upload`) check out nothing and run no project code. | `release.yml` `upload`, `record-upload` |
| H-2 | Drive write key is an ordinary repo secret available to the job that runs project code | `PEAR_PRIMARY_KEY` exists ONLY in the `pear-publish` Environment, consumed ONLY by `stage`, which never holds `contents: write` and never checks out project code. The key reaches `stage.js` through the environment, never argv. | `release.yml` `stage`; `pear-publish` |
| H-3 | Action referenced by a moving ref (`@main`) can rewrite what CI runs | Every `uses:` is SHA-pinned with a `# vX.Y.Z` comment; seedpod's own refs use the `SEEDPOD_PIN_SHA` placeholder. `lint.yml` (zizmor) gates new unpinned refs. | all workflows/actions; `lint.yml` |
| H-4 | `pull_request_target` / fork triggers run privileged with attacker code | Only triggers are `release: {types:[published]}` and `workflow_call`. | `release.yml` `on:` |
| H-5 | Cache poisoning or release-time dependency resolution carries a payload into a trusted job | No `actions/cache`. Every install is `npm ci --ignore-scripts` from a committed lockfile — the project's in the build plane (no lockfile ⇒ refuse), seedpod's own in the seed plane. Nothing resolves versions at release time. | `build-binaries`; `pear-publish` |
| H-6 | Template injection: attacker-influenced values (`tag_name`, release body, repo name) interpolated into `run:` | All attacker-influenceable values enter `run:` via `env:` only. `test/steps.test.js` loads every `run:` block; none contains `${{`. | every `run:` |
| H-7 | Checkout of the wrong commit — `target_commitish` can move after the tag | `resolve` dereferences the **tag** to its commit; both checkouts (`build`, and `assemble`'s package.json-only sparse checkout) assert `HEAD` equals it. | `release.yml` `resolve`, `build`, `assemble` |
| H-9 | Leaked checkout credentials in the workspace | `persist-credentials: false` on both checkouts. | `release.yml` |
| H-10 | Runner exfiltrates secrets to an arbitrary endpoint | `harden-runner` `egress-policy: block` + allow-list on every job except `stage` (RR-2). | every job |
| H-11 | Over-broad `GITHUB_TOKEN` | Top-level `permissions: {}`; each job re-grants the minimum. | `release.yml` |

### Integrity of what reaches the drive

| # | Hazard | Control | Where |
|---|---|---|---|
| H-8 | A swapped Release asset (GitHub does not enforce asset immutability) serves poisoned bytes | Release assets are transport, not the integrity root. The sigstore attestation covers every binary, `seedpod.json`, `deployment.tar` and `SHA256SUMS`; the seed plane verifies each with a pinned `--repo` + `--signer-workflow`. | `attest`; `pear-publish` verify |
| H-12 | **Mix-and-match:** an OLDER release's validly attested binary or `seedpod.json` swapped onto this Release. Attestation verifies a digest, not a release. | `seedpod.json` must name this tag and this commit; every binary must match its digest there; `deployment.tar` must embed a byte-identical `seedpod.json`. Extra assets never enter the drive. | `pear-publish` verify; `test/steps.test.js` |
| H-13 | **Implicit genesis over an existing drive** — the old "no snapshot ⇒ start from empty" path. Measured: pear-ci reports success while readers get old bytes, or the core is frozen on conflict. | No attested stage record for the derived link ⇒ refuse, unless `genesis-tag` equals this tag exactly. `gh` failures abort rather than reading as "no releases". | `pear-publish` head; `test/pear-ci.test.js` |
| H-14 | **Resuming from the wrong snapshot** — semver-previous instead of the drive's head (hotfixes), prereleases moving the drive, a hand-attached `snapshot.json` | Head = the attested `stage.json` with the greatest length for this link; its `snapshot.json` must match the digest the record attests. Prereleases are never staged. | `pear-publish` head; `resolve` |
| H-15 | **Wrong drive:** a mis-wired key or changed namespace stages binaries whose compiled-in `upgrade` link points at another drive | The link is derived offline and must equal package.json's `upgrade` (and/or `drive-link`) before the network is touched. At least one anchor is required. | `pear-publish` link; `derive-link.js` |
| H-16 | **Dead-on-arrival binaries:** darwin-arm64 built off-Mac (stale signature); a binary of the wrong format; a name bare-build and the updater disagree on; a binary that lost +x in transit | darwin-arm64 on `macos-15` + `codesign --verify --strict`; `file` format assertion per host; name must be lowercase-and-hyphens; mode set in `assemble`, carried in a tar, re-checked in the seed plane. | `build-binaries`; `assemble`; `pear-publish` verify |
| H-17 | **Lost head:** the drive moved but its new snapshot was not saved (the old scrape failed after staging; artifact retention lapsed) | `stage.json` is written the moment pear-ci returns, before any later assertion; it is uploaded whenever it exists (`always()`), kept 30 days as an artifact, and attached by a job not gated on attestation. | `pear-publish` stage; `release.yml` `stage`, `record-*` |
| H-18 | **Unbounded wait:** nothing seeding ⇒ the job hangs until the six-hour limit | `stage.js` races pear-ci against `stage-timeout-minutes` and reports the cause; `timeout-minutes: 45` backstop. | `stage.js`; `test/stage.test.js` |

## TanStack lockdown coverage

| Lockdown | Control |
|---|---|
| SHA-pin every action | H-3 |
| Least privilege / no ambient write | H-1, H-11 |
| No `${{ }}` of untrusted input in `run:` | H-6 |
| `persist-credentials: false` | H-9 |
| Split build from publish authority | H-1, H-2 |
| zizmor + actionlint on workflow changes | `lint.yml` |
| Pinned-update automation | Dependabot/Renovate on the single pin (README § Pin conventions) |
| Cache isolation | H-5 |
| No `pull_request_target` / `workflow_run` | H-4 |

## Residual risks (named, not hidden)

- **RR-1 — Asset upload requires `contents: write`.** GitHub has no assets-only scope, so
  `upload` and `record-upload` hold `contents: write`. Mitigated, not eliminated: both are
  code-free by contract — no checkout, no install, a single pinned `gh release upload` via the
  `release-assets` composite. Anyone holding `contents: write` can also tamper with assets; H-8,
  H-12 and H-14 are what make that tampering detectable rather than effective.
- **RR-2 — `stage` egress cannot be allow-listed.** pear-ci replicates over the hyperswarm DHT
  (arbitrary UDP peers), so `stage` runs `egress-policy: audit`. Compensating controls: no project
  code; the toolchain from seedpod's own committed lockfile with install scripts disabled; the
  key scoped to the Environment and kept off argv; the audit log retained as `stage-egress-audit`.
- **RR-3 — A drive with no seeder online cannot be staged.** Measured (MEASURED.md): pear-ci
  waits for a peer to catch up to the snapshot and to replicate the new blocks. seedpod fails at
  `stage-timeout-minutes` with that diagnosis rather than hanging. A genesis stage over an
  existing drive is *not* a fallback — see H-13.
- **RR-4 — A stage that times out after writing leaves the drive ahead of its last record.**
  If pear-ci appended and a peer replicated part of it before the deadline, no `stage.json` is
  written, and the next run's resume is refused (`length … higher than … snapshot`). Fails
  closed; recovery is an operator procedure (OPERATIONS.md § Recovering a lost head).
- **RR-5 — The stale-snapshot refusal depends on a seeder holding newer state.** pear-ci only
  notices a stale snapshot by replicating past it. seedpod's head selection (greatest attested
  length) is the primary control; an attacker who can delete the newest stage records AND has
  taken every newer seeder offline could steer a resume to a stale head. Requires both repo
  write and control of the seeders.
- **RR-6 — darwin-arm64 builds on a GitHub-hosted macOS runner.** harden-runner's macOS agent
  is used, but its coverage differs from Linux's. The job runs project code with `contents: read`
  and no secrets, the same posture as every other build leg.
- **RR-7 — pear-ci library surface.** `stage.js` uses pear-ci's documented constructor, `ready()`,
  `stage()` (returning `{key, length}` since 0.1.2), `drive.core.id` and the `diff`/`mirrored`
  events. Pinned by lockfile; `test/` re-measures it on every change to `actions/`.
