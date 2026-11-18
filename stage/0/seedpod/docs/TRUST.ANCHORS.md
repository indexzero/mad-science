# seedpod — Trust Anchors

## Release ⇔ version ⇔ drive

seedpod's trust rests on one construction: publishing is triggered ONLY by
`release: {types:[published]}`, so there is exactly one workflow run — and at most one drive stage
— per GitHub Release, per version.

```
GitHub Release ──1:1──▶ version (tag) ──1:1──▶ deployment.tar ──staged──▶ pear:// drive @ length N
   (tag v1.2.3)            1.2.3           (attested, embeds             │
        │                                    seedpod.json)               │
        │                                                                 │
        └── seedpod.json (attested) ◀── names tag + commit ──┐            │
        └── stage.json  (attested) ◀── names tag + link + length + inputs ┘
```

- The **tag** names the version; `package.json`'s `version` must equal it (asserted, never
  rewritten).
- The tag resolves to a **commit sha** (the tag object dereferenced, not `target_commitish`).
- **`seedpod.json`** binds the binaries to that tag and commit. It is on the Release AND at the
  root of the drive, byte-identical.
- **`stage.json`** binds the drive's link and new length to the exact `seedpod.json` and
  `deployment.tar` that were staged, and to the snapshot that describes that state.
- The **attestations** (public sigstore store, append-only, outside the repo) cover all of it.
  They — not the mutable Release assets — are the integrity root.

Prereleases are built, attested and attached, but never staged.

## Release assets

| Asset | What it is |
|---|---|
| `<app>-<host>[.exe]` | One standalone binary per host (`.exe` on win32). |
| `seedpod.json` | The manifest below. |
| `deployment.tar` | The exact tree the drive holds: `package.json` (the project's, verbatim), `pear.json` if any, `seedpod.json`, `by-arch/<host>/app/<app>[.exe]`. Deterministic: same inputs, same bytes. |
| `SHA256SUMS` | sha256 of all of the above. |
| `stage.json` | The stage record (below). Added by the seed plane. |
| `snapshot.json` | pear-ci's snapshot after this stage: the drive's head. Added by the seed plane. |

Every one is attested. `stage.json` and `snapshot.json` are attested by the `record-attest` job.

## `seedpod.json`

```json
{
  "name": "<package.json productName ?? name>",
  "version": "<tag minus leading v>",
  "tag": "<tag_name>",
  "source": "git+https://github.com/<owner>/<repo>.git#<resolved-commit-sha>",
  "release": "<release html_url>",
  "upgrade": "<package.json upgrade link, or null>",
  "assets": { "<binary file>": "sha256-<hex>" },
  "hosts": { "<host>": "<binary file>" }
}
```

- `source` is the literal git URI including the tag's commit.
- `upgrade` is the link compiled into the binaries. The seed plane refuses to stage unless the
  drive it derives from the key is this link.
- `assets` covers the binaries; the same digests appear in `SHA256SUMS`.

## `stage.json`

```json
{
  "tag": "<tag_name>",
  "source": "<seedpod.json source>",
  "link": "pear://<drive key>",
  "length": 42,
  "changed": 6,
  "mode": "resume | genesis",
  "previous": { "tag": "<tag resumed from>", "length": 36 },
  "snapshot": { "sha256": "sha256-<hex of snapshot.json>" },
  "inputs": { "seedpod.json": "sha256-<hex>", "deployment.tar": "sha256-<hex>" },
  "pearCi": "0.1.2"
}
```

`length` is the drive's metadata core length after staging; `previous` is `null` on genesis.
Together the records form a chain: each names the head it resumed from, so the drive's whole
history is reconstructible from Releases alone.

## Consumer verification

Verify a Release's assets against the attestation, with the same identity predicate the seed plane
uses:

```sh
gh release download <tag> --repo <owner>/<repo> --dir ./verify

for f in ./verify/*; do
  gh attestation verify "$f" \
    --repo <owner>/<repo> \
    --signer-workflow <owner>/<repo>/.github/workflows/release.yml
done
```

Then check that the manifest is for THIS release, which an attestation alone does not prove (it
verifies digests, not which release they came from):

```sh
jq -r '.tag, .source' ./verify/seedpod.json
#  <tag>
#  git+https://github.com/<owner>/<repo>.git#<sha>

# Confirm <sha> is the tag's COMMIT — dereferencing an annotated tag the same way `resolve` does.
SHA=$(gh api repos/<owner>/<repo>/git/ref/tags/<tag> --jq '.object.sha')
TYPE=$(gh api repos/<owner>/<repo>/git/ref/tags/<tag> --jq '.object.type')
if [ "$TYPE" = "tag" ]; then
  SHA=$(gh api repos/<owner>/<repo>/git/tags/"$SHA" --jq '.object.sha')
fi
echo "$SHA"
```

And that the drive holds what this release says it staged:

```sh
jq . ./verify/stage.json                     # link + length + input digests
sha256sum ./verify/deployment.tar            # == stage.json .inputs["deployment.tar"]
# The drive carries the same manifest at its root:
#   /seedpod.json on pear://<link> is byte-identical to ./verify/seedpod.json
```

### `--signer-workflow` depends on adoption mode

The attestations are signed by whichever workflow file runs the attest jobs:

- **In-tree adoption** (you copied `release.yml` into `.github/workflows/release.yml`): use
  `<owner>/<repo>/.github/workflows/release.yml` — the default when `signer-workflow` is unset.
- **Reusable-call adoption** (you `uses:` seedpod's reusable workflow): the attest jobs run under
  seedpod's identity, so use `OWNER/seedpod/.github/workflows/release.yml`, pass it as the
  `signer-workflow` input, and use the same value in your own verify calls.

## Installing the drive

```sh
npx pear-install pear://<key>      # portable; same module via npm
# Pear v3 CLI also exposes it as:  pear install pear://<key>
```

`<key>` is fixed by the primary key + namespace, so it is stable across releases. Rotating the
primary key mints a NEW drive — consumers must re-anchor (see OPERATIONS.md § Key ceremony).
