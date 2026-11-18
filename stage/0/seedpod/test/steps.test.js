'use strict'

// The workflow's own bash, executed. Each test loads a `run:` block straight out of
// workflows/release.yml or actions/pear-publish/action.yml — no copy that could drift — and runs
// it the way a runner does (`bash --noprofile --norc -eo pipefail`), with `gh` stubbed.
//
// The stub's `attestation verify` has sigstore's real semantics: it passes for ANY file whose
// digest was ever attested by the workflow, regardless of which release that was. So the
// mix-and-match tests below are the actual attack, and what stops it is seedpod's own binding to
// seedpod.json — not the attestation.
//
// Needs GNU tar (the assemble step uses --sort=name). On a non-GNU host set GNU_TAR=<path>.

const { test } = require('node:test')
const assert = require('node:assert')
const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const yaml = require('js-yaml')

const ROOT = path.join(__dirname, '..')
const RELEASE = yaml.load(fs.readFileSync(path.join(ROOT, 'workflows/release.yml'), 'utf8'))
const PUBLISH = yaml.load(fs.readFileSync(path.join(ROOT, 'actions/pear-publish/action.yml'), 'utf8'))
const TOOLCHAIN = path.join(ROOT, 'actions/pear-publish')
const { deriveLink } = require('../actions/pear-publish/derive-link.js')

const REPO = 'acme/hello'
const SHA = 'a'.repeat(40)
const APP = 'hello-pear'
const HOSTS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']
const KEY = '5e'.repeat(32)
const SIGNER = `${REPO}/.github/workflows/release.yml`

const ASSEMBLE = jobStep(RELEASE, 'assemble', 'Assemble deployment, seedpod.json and SHA256SUMS')
const VERIFY = compositeStep(PUBLISH, 'verify')
const LINK = compositeStep(PUBLISH, 'link')
const HEAD = compositeStep(PUBLISH, 'head')

const GNU_TAR = findGnuTar()
const needsTar = GNU_TAR ? {} : { skip: 'GNU tar not found (set GNU_TAR=<path>)' }

// --- assemble -------------------------------------------------------------------------------

test('assemble: the pear-build layout, executable, with seedpod.json, deterministic', needsTar, (t) => {
  const a = assemble(t, 'v1.2.3')
  assert.strictEqual(a.code, 0, a.err)

  const listing = run(t, 'tar', ['-tvf', path.join(a.dist, 'deployment.tar')]).out
  for (const host of HOSTS) {
    const ext = host.startsWith('win32') ? '.exe' : ''
    const line = listing.split('\n').find((l) => l.endsWith(`by-arch/${host}/app/${APP}${ext}`))
    assert.ok(line, `deployment holds by-arch/${host}/app/${APP}${ext}`)
    assert.strictEqual(line[3] === 'x', !ext, `${host}: owner-execute is ${!ext}`)
  }
  assert.match(listing, /\.\/package\.json$/m)
  assert.match(listing, /\.\/seedpod\.json$/m)

  const manifest = JSON.parse(fs.readFileSync(path.join(a.dist, 'seedpod.json')))
  assert.strictEqual(manifest.source, `git+https://github.com/${REPO}.git#${SHA}`)
  assert.strictEqual(manifest.upgrade, 'pear://placeholder')
  assert.strictEqual(manifest.hosts['win32-x64'], `${APP}-win32-x64.exe`)

  const again = assemble(t, 'v1.2.3')
  assert.strictEqual(digest(path.join(again.dist, 'deployment.tar')), digest(path.join(a.dist, 'deployment.tar')))
})

test('assemble: refuses a package.json version that is not the tag', needsTar, (t) => {
  const a = assemble(t, 'v9.9.9', { pkgVersion: '1.2.3' })
  assert.notStrictEqual(a.code, 0)
  assert.match(a.out, /package\.json version is '1\.2\.3' but the tag v9\.9\.9/)
})

// --- verify ---------------------------------------------------------------------------------

test('verify: accepts this release, attested and bound to this tag and commit', needsTar, (t) => {
  const gh = release(t, 'v1.2.3')
  const r = verify(t, gh, 'v1.2.3')
  assert.strictEqual(r.code, 0, r.out + r.err)
  assert.strictEqual(r.outputs.app, APP)
  assert.strictEqual(r.outputs.upgrade, 'pear://placeholder')
})

test('verify: refuses an asset with no attestation', needsTar, (t) => {
  const gh = release(t, 'v1.2.3')
  gh.unattest(`${APP}-linux-x64`)
  const r = verify(t, gh, 'v1.2.3')
  assert.notStrictEqual(r.code, 0)
})

test('verify: refuses an OLDER release binary swapped in, though validly attested', needsTar, (t) => {
  const gh = release(t, 'v1.2.3')
  const old = release(t, 'v1.2.2', { content: 'old' })
  gh.swapIn(`${APP}-linux-x64`, old.file('v1.2.2', `${APP}-linux-x64`), old)
  const r = verify(t, gh, 'v1.2.3')
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /digest does not match seedpod\.json|SHA256SUMS|FAILED/)
})

test("verify: refuses another release's seedpod.json, though validly attested", needsTar, (t) => {
  const gh = release(t, 'v1.2.3')
  const old = release(t, 'v1.2.2', { content: 'old' })
  gh.swapIn('seedpod.json', old.file('v1.2.2', 'seedpod.json'), old)
  const r = verify(t, gh, 'v1.2.3')
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /seedpod\.json is for tag v1\.2\.2, not v1\.2\.3/)
})

test('verify: refuses a deployment whose binary lost its execute bit', needsTar, (t) => {
  const gh = release(t, 'v1.2.3', { chmodInTar: 0o644 })
  const r = verify(t, gh, 'v1.2.3')
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /is not executable/)
})

// --- link -----------------------------------------------------------------------------------

test('link: passes when package.json upgrade is the derived link', async (t) => {
  const link = await deriveLink(KEY, APP)
  const r = linkStep(t, { UPGRADE: link })
  assert.strictEqual(r.code, 0, r.out + r.err)
  assert.strictEqual(r.outputs.link, link)
})

test('link: refuses when the binaries update from a different drive', async (t) => {
  const other = await deriveLink(KEY, APP + '-elsewhere')
  const r = linkStep(t, { UPGRADE: other })
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /would look for updates on a drive this run does not write/)
})

test('link: refuses with no anchor at all', (t) => {
  const r = linkStep(t, {})
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /nothing to check the drive link against/)
})

// --- head -----------------------------------------------------------------------------------

test('head: no record and no affirmation refuses — never an implicit genesis', (t) => {
  const r = head(t, gh(t), { TAG: 'v1.0.0' })
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /genesis was not affirmed for v1\.0\.0/)
})

test('head: genesis only when affirmed for exactly this tag', (t) => {
  assert.notStrictEqual(head(t, gh(t), { TAG: 'v1.0.0', GENESIS_TAG: 'v0.9.0' }).code, 0)
  const r = head(t, gh(t), { TAG: 'v1.0.0', GENESIS_TAG: 'v1.0.0' })
  assert.strictEqual(r.code, 0, r.out)
  assert.strictEqual(r.outputs.mode, 'genesis')
})

test('head: a hotfix resumes from the drive head, not the semver predecessor', (t) => {
  const g = gh(t)
  g.record('v1.0.0', { length: 5 })
  g.record('v1.1.0', { length: 9 })
  const r = head(t, g, { TAG: 'v1.0.1' })
  assert.strictEqual(r.code, 0, r.out)
  assert.strictEqual(r.outputs.mode, 'resume')
  assert.strictEqual(r.outputs['prev-tag'], 'v1.1.0')
  assert.strictEqual(r.outputs['prev-length'], '9')
})

test('head: a re-run of a staged tag resumes from its own record', (t) => {
  const g = gh(t)
  g.record('v1.0.0', { length: 5 })
  g.record('v1.1.0', { length: 9 })
  const r = head(t, g, { TAG: 'v1.1.0' })
  assert.strictEqual(r.outputs['prev-tag'], 'v1.1.0')
})

test('head: genesis-tag is ignored once the drive has history', (t) => {
  const g = gh(t)
  g.record('v1.0.0', { length: 5 })
  const r = head(t, g, { TAG: 'v1.1.0', GENESIS_TAG: 'v1.1.0' })
  assert.strictEqual(r.outputs.mode, 'resume')
  assert.match(r.out, /genesis-tag v1\.1\.0 ignored/)
})

test("head: another drive's records are skipped, so a rotated key needs genesis", (t) => {
  const g = gh(t)
  g.record('v1.0.0', { length: 5, link: 'pear://some-old-drive' })
  assert.notStrictEqual(head(t, g, { TAG: 'v2.0.0' }).code, 0)
  assert.strictEqual(head(t, g, { TAG: 'v2.0.0', GENESIS_TAG: 'v2.0.0' }).outputs.mode, 'genesis')
})

test('head: refuses a snapshot that is not the one its record attests', (t) => {
  const g = gh(t)
  g.record('v1.0.0', { length: 5, tamperSnapshot: true })
  const r = head(t, g, { TAG: 'v1.1.0' })
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /not the one its stage record attests/)
})

test('head: refuses an unattested stage record rather than skipping it', (t) => {
  const g = gh(t)
  g.record('v1.0.0', { length: 5 })
  g.record('v1.1.0', { length: 9, attested: false })
  const r = head(t, g, { TAG: 'v1.2.0' })
  assert.notStrictEqual(r.code, 0)
  assert.match(r.out, /stage\.json on v1\.1\.0 does not verify/)
})

// --- harness --------------------------------------------------------------------------------

const LINK_FOR_HEAD = 'pear://drive-under-test'

// GitHub sets every `env:` key a step declares — as '' when the input is unset — so do the same.
function linkStep(t, env) {
  return step(t, LINK, { PEAR_PRIMARY_KEY: KEY, TOOLCHAIN, APP, UPGRADE: '', DRIVE_LINK: '', NAMESPACE_INPUT: '', ...env })
}

function head(t, g, env) {
  return step(t, HEAD, { LINK: LINK_FOR_HEAD, SIGNER_WORKFLOW: SIGNER, GENESIS_TAG: '', ...env }, g)
}

function verify(t, g, tag) {
  return step(t, VERIFY, { TAG: tag, SHA, SIGNER_WORKFLOW: SIGNER }, g)
}

// Run assemble over a fake project and fake binaries; return the dist directory.
function assemble(t, tag, opts = {}) {
  const work = tmpdir(t)
  fs.writeFileSync(
    path.join(work, 'package.json'),
    JSON.stringify({ name: APP, version: opts.pkgVersion || tag.slice(1), upgrade: 'pear://placeholder' })
  )
  fs.mkdirSync(path.join(work, 'bin'))
  for (const host of HOSTS) {
    const ext = host.startsWith('win32') ? '.exe' : ''
    fs.writeFileSync(path.join(work, 'bin', `${APP}-${host}${ext}`), `${opts.content || 'new'} ${host}`)
  }
  const r = step(t, ASSEMBLE, {
    VERSION: tag.slice(1),
    TAG: tag,
    SHA,
    RELEASE_URL: `https://github.com/${REPO}/releases/tag/${tag}`
  }, null, work)
  if (opts.chmodInTar !== undefined && r.code === 0) {
    // Rebuild the tarball with a binary that lost +x, and re-sum: an attacker-free way to get
    // exactly the transit failure seedpod must catch.
    const tree = tmpdir(t)
    run(t, 'tar', ['-xf', path.join(work, 'dist/deployment.tar'), '-C', tree])
    fs.chmodSync(path.join(tree, `by-arch/linux-x64/app/${APP}`), opts.chmodInTar)
    run(t, 'tar', ['--sort=name', '--format=gnu', '-C', tree, '-cf', path.join(work, 'dist/deployment.tar'), '.'])
    const sums = run(t, 'bash', ['-c', 'cd "$1" && rm SHA256SUMS && sha256sum -- * > SHA256SUMS', '_', path.join(work, 'dist')])
    assert.strictEqual(sums.code, 0, sums.err)
  }
  return { ...r, dist: path.join(work, 'dist') }
}

// A Release on the fake GitHub, built by the real assemble step, every asset attested.
function release(t, tag, opts = {}) {
  const a = assemble(t, tag, opts)
  assert.strictEqual(a.code, 0, a.out + a.err)
  const g = opts.gh || gh(t)
  for (const f of fs.readdirSync(a.dist)) g.publish(tag, f, path.join(a.dist, f))
  return g
}

// The fake `gh`. State lives in a directory: releases/<tag>/<asset>, an `attested` digest list.
function gh(t) {
  const dir = tmpdir(t)
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.mkdirSync(path.join(dir, 'releases'))
  fs.writeFileSync(path.join(dir, 'attested'), '')
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/usr/bin/env bash
set -euo pipefail
F=${JSON.stringify(dir)}
case "$1 $2" in
  "release download")
    tag="$3"; shift 3; dir=""; pats=()
    while [ $# -gt 0 ]; do
      case "$1" in --dir) dir="$2"; shift 2 ;; --pattern) pats+=("$2"); shift 2 ;; *) shift ;; esac
    done
    [ -d "$F/releases/$tag" ] || { echo "release not found: $tag" >&2; exit 1; }
    mkdir -p "$dir"
    if [ \${#pats[@]} -eq 0 ]; then cp "$F/releases/$tag"/* "$dir"/
    else for p in "\${pats[@]}"; do cp "$F/releases/$tag/$p" "$dir"/ 2>/dev/null || true; done; fi ;;
  "attestation verify")
    d=$(sha256sum -- "$3" | cut -d' ' -f1)
    grep -qx "$d" "$F/attested" || { echo "no attestation for $3" >&2; exit 1; } ;;
  api\\ *)
    q=""; while [ $# -gt 0 ]; do [ "$1" = "--jq" ] && q="$2"; shift; done
    node -e '
      const fs = require("fs"), p = require("path"), r = p.join(process.argv[1], "releases")
      console.log(JSON.stringify(fs.readdirSync(r).map((tag) => ({
        tag_name: tag, draft: false, assets: fs.readdirSync(p.join(r, tag)).map((name) => ({ name }))
      }))))' "$F" | jq -r "$q" ;;
  *) echo "gh stub: unhandled: $*" >&2; exit 2 ;;
esac
`,
    { mode: 0o755 }
  )
  const api = {
    bin,
    file: (tag, name) => path.join(dir, 'releases', tag, name),
    publish(tag, name, src, attest = true) {
      fs.mkdirSync(path.join(dir, 'releases', tag), { recursive: true })
      fs.copyFileSync(src, api.file(tag, name))
      if (attest) fs.appendFileSync(path.join(dir, 'attested'), digest(src) + '\n')
    },
    unattest(name) {
      const tags = fs.readdirSync(path.join(dir, 'releases'))
      const gone = new Set(tags.map((tag) => api.file(tag, name)).filter(fs.existsSync).map(digest))
      const kept = fs.readFileSync(path.join(dir, 'attested'), 'utf8').split('\n').filter((d) => d && !gone.has(d))
      fs.writeFileSync(path.join(dir, 'attested'), kept.join('\n') + '\n')
    },
    // Replace an asset of every release here with a file attested elsewhere (the attack).
    swapIn(name, src, other) {
      for (const tag of fs.readdirSync(path.join(dir, 'releases'))) api.publish(tag, name, src)
      void other
    },
    // A previous stage: stage.json + snapshot.json, bound by digest, attested unless told not to.
    record(tag, { length, link = LINK_FOR_HEAD, attested = true, tamperSnapshot = false }) {
      const tmp = tmpdir(t)
      const snapshot = path.join(tmp, 'snapshot.json')
      fs.writeFileSync(snapshot, JSON.stringify([{ key: 'k', length }]))
      const stage = path.join(tmp, 'stage.json')
      fs.writeFileSync(stage, JSON.stringify({ tag, link, length, snapshot: { sha256: 'sha256-' + digest(snapshot) } }))
      if (tamperSnapshot) fs.writeFileSync(snapshot, JSON.stringify([{ key: 'k', length: length - 1 }]))
      api.publish(tag, 'snapshot.json', snapshot, false)
      api.publish(tag, 'stage.json', stage, attested)
    }
  }
  return api
}

// Run one `run:` block as a runner would.
function step(t, script, env, g = null, cwd = null) {
  const work = cwd || tmpdir(t)
  const outputFile = path.join(tmpdir(t), 'output')
  fs.writeFileSync(outputFile, '')
  const file = path.join(tmpdir(t), 'step.sh')
  fs.writeFileSync(file, script)
  const shims = tmpdir(t)
  if (GNU_TAR) fs.symlinkSync(GNU_TAR, path.join(shims, 'tar'))
  const PATH = [g && g.bin, shims, process.env.PATH].filter(Boolean).join(path.delimiter)
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', file], {
    cwd: work,
    encoding: 'utf8',
    env: {
      PATH,
      HOME: process.env.HOME,
      GH_TOKEN: 'stub',
      GITHUB_REPOSITORY: REPO,
      GITHUB_WORKSPACE: work,
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: path.join(tmpdir(t), 'summary'),
      RUNNER_TEMP: tmpdir(t),
      WORK_DIR: 'seedpod-stage',
      ...env
    }
  })
  const outputs = {}
  for (const line of fs.readFileSync(outputFile, 'utf8').split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) outputs[line.slice(0, i)] = line.slice(i + 1)
  }
  return { code: r.status, out: r.stdout + r.stderr, err: r.stderr, outputs }
}

function jobStep(workflow, job, name) {
  const s = workflow.jobs[job].steps.find((x) => x.name === name)
  assert.ok(s && s.run, `${job}: step "${name}" not found`)
  return s.run
}

function compositeStep(action, id) {
  const s = action.runs.steps.find((x) => x.id === id)
  assert.ok(s && s.run, `composite step id "${id}" not found`)
  return s.run
}

function run(t, cmd, argv) {
  const shims = tmpdir(t)
  if (GNU_TAR) fs.symlinkSync(GNU_TAR, path.join(shims, 'tar'))
  const r = spawnSync(cmd, argv, { encoding: 'utf8', env: { ...process.env, PATH: shims + path.delimiter + process.env.PATH } })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

function findGnuTar() {
  for (const candidate of [process.env.GNU_TAR, 'tar', 'gtar'].filter(Boolean)) {
    const r = spawnSync(candidate, ['--version'], { encoding: 'utf8' })
    if (r.status === 0 && /GNU tar/.test(r.stdout)) return candidate === 'tar' ? null || which('tar') : which(candidate)
  }
  return null
}

function which(cmd) {
  if (path.isAbsolute(cmd)) return cmd
  const r = spawnSync('bash', ['-c', `command -v ${cmd}`], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}

function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seedpod-steps-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
