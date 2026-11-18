'use strict'

// Measured, not reasoned: the pear-ci behaviours seedpod's safety argument rests on.
//
// Every test here runs against the EXACT toolchain the pear-publish action installs
// (../actions/pear-publish/node_modules, from its committed lockfile), on a local
// @hyperswarm/testnet with a seeding peer -- staging does not complete until another peer has the
// blocks, so the seeder is part of the system under test, not scaffolding.
//
// If one of these starts failing after a pear-ci bump, the corresponding control in seedpod is
// built on a fact that is no longer true. Read the failure before touching the assertion.

const { test } = require('node:test')
const assert = require('node:assert')
const { createRequire } = require('node:module')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const action = createRequire(path.join(__dirname, '../actions/pear-publish/package.json'))
const PearCI = action('pear-ci')
const Corestore = action('corestore')
const Hyperswarm = action('hyperswarm')
const Hyperdrive = action('hyperdrive')
const { deriveLink } = require('../actions/pear-publish/derive-link.js')
const createTestnet = require('@hyperswarm/testnet')

const PRIMARY_KEY = Buffer.alloc(32, 7)
const NAME = 'seedpod-test'

test('derive-link computes, offline, the exact link pear-ci stages to', async (t) => {
  const net = await testnet(t)
  const expected = await deriveLink(PRIMARY_KEY, NAME)

  const { result } = await stage(t, net, { app: ['v1', 0o755] }, tmpfile(t, 'snapshot.json'))

  assert.strictEqual('pear://' + result.key, expected)
})

test('derive-link: a different namespace is a different drive', async () => {
  const a = await deriveLink(PRIMARY_KEY, NAME)
  const b = await deriveLink(PRIMARY_KEY, NAME + '-other')
  assert.notStrictEqual(a, b)
})

test('derive-link refuses a key that is not 32 bytes of hex', async () => {
  await assert.rejects(deriveLink('ab'.repeat(31), NAME), /64 hex characters/)
  await assert.rejects(deriveLink('zz'.repeat(32), NAME), /64 hex characters/)
})

// Why seedpod chmods every non-win32 binary before staging: the drive's `executable` flag is read
// from the SOURCE FILE'S MODE. A binary that lost +x in transit (upload-artifact, gh release
// download) lands on the drive non-executable, and nothing downstream puts it back.
test('the drive records executable from the source file mode', async (t) => {
  const net = await testnet(t)
  const { ci } = await stage(
    t,
    net,
    { app: ['binary', 0o755], 'notes.txt': ['plain', 0o644] },
    tmpfile(t, 'snapshot.json')
  )

  const drive = await reader(t, net, ci.drive.key)
  assert.strictEqual((await drive.entry('/app')).value.executable, true)
  assert.strictEqual((await drive.entry('/notes.txt')).value.executable, false)
})

// The snapshot round trip seedpod relies on: fresh storage on every run, the previous snapshot
// carried forward, the same drive moved forward rather than forked.
test('fresh storage + previous snapshot resumes the same drive', async (t) => {
  const net = await testnet(t)
  const snapshot = tmpfile(t, 'snapshot.json')

  const first = await stage(t, net, { app: ['v1', 0o755] }, snapshot)
  const second = await stage(t, net, { app: ['v2', 0o755] }, snapshot, { seeder: first.seeder })

  assert.strictEqual(second.result.key, first.result.key)
  assert.ok(second.result.length > first.result.length, 'the drive moved forward')
})

// The hotfix case: resuming from an OLDER release's snapshot while the network holds a newer
// drive. pear-ci catches up from the seeder and then refuses, because the core is longer than the
// snapshot claims. Fails closed -- but only because a seeder held the newer state.
test('a stale snapshot is refused when the network is ahead of it', async (t) => {
  const net = await testnet(t)
  const snapshot = tmpfile(t, 'snapshot.json')

  const first = await stage(t, net, { app: ['v1', 0o755] }, snapshot)
  const stale = tmpfile(t, 'stale.json')
  fs.copyFileSync(snapshot, stale)
  await stage(t, net, { app: ['v2', 0o755] }, snapshot, { seeder: first.seeder })

  const ci = new PearCI(PRIMARY_KEY, NAME, stale, target(t, { app: ['v3', 0o755] }), tmpdir(t), false, {
    bootstrap: net.bootstrap
  })
  defer(t, () => ci.close().catch(() => {}))
  await assert.rejects(ci.ready(), /higher than length in snapshot\.json/)
})

// THE reason seedpod never takes the genesis path implicitly.
//
// With no snapshot, pear-ci waits for nothing: it opens fresh storage at length 0 and writes. Over
// a drive that already exists, that is a second history signed by the same key. What happens next
// is a race between the swarm connecting and the mirror appending, and measured across repeated
// runs on this toolchain it produced three outcomes -- none of them a correct drive:
//
//   * pear-ci reports SUCCESS and a fresh reader gets the OLD bytes under the new entry (the
//     common case: the blobs core forked at the same offsets the seeder already holds);
//   * hypercore logs "conflict detected", freezes the core and closes its sessions;
//   * pear-ci throws partway through.
//
// So "missing snapshot => full re-stage" (the original RR-3) was wrong. The invariant asserted here
// is the one seedpod depends on: genesis over an existing drive never yields a drive that serves
// what was staged. If this test ever fails, pear-ci has learned to catch up before writing -- the
// genesis gate stays harmless, but THREAT.MODEL RR-3 should be revisited.
test('genesis over an existing drive never serves what was staged', async (t) => {
  const net = await testnet(t)
  const first = await stage(t, net, { app: ['OLD-binary-v1', 0o755] }, tmpfile(t, 'snapshot.json'))

  const NEW = 'NEW-binary-v2, longer than v1'
  let outcome
  try {
    // Empty snapshot, fresh storage: exactly what "no previous snapshot.json => genesis" did.
    await stage(t, net, { app: [NEW, 0o755] }, tmpfile(t, 'empty.json'), {
      seeder: first.seeder,
      quiet: true
    })
    const drive = await reader(t, net, first.ci.drive.key)
    outcome = String(await withTimeout(drive.get('/app'), 5000))
  } catch (err) {
    outcome = 'error: ' + err.message
  }

  assert.notStrictEqual(outcome, NEW, 'a fresh reader got the newly staged bytes')
})

// The negative control for the test above. Without it, a reader that simply never worked would
// make "never serves what was staged" pass vacuously. Same scenario, but carrying the snapshot
// forward: the reader MUST get the new bytes.
test('control: with the snapshot carried forward, a reader gets what was staged', async (t) => {
  const net = await testnet(t)
  const snapshot = tmpfile(t, 'snapshot.json')
  const first = await stage(t, net, { app: ['OLD-binary-v1', 0o755] }, snapshot)

  const NEW = 'NEW-binary-v2, longer than v1'
  await stage(t, net, { app: [NEW, 0o755] }, snapshot, { seeder: first.seeder })
  const drive = await reader(t, net, first.ci.drive.key)

  assert.strictEqual(String(await withTimeout(drive.get('/app'), 5000)), NEW)
})

// --- harness -------------------------------------------------------------------------------

async function stage(t, net, files, snapshot, opts = {}) {
  const ci = new PearCI(PRIMARY_KEY, NAME, snapshot, target(t, files), tmpdir(t), false, {
    bootstrap: net.bootstrap
  })
  // stage() closes on success; a pear-ci that throws partway (one genesis outcome) does not, and
  // its swarm would keep the test process alive. close() is idempotent.
  defer(t, () => ci.close().catch(() => {}))
  await ci.ready()
  const seeder = opts.seeder || (await seed(t, net, ci.drive.key, ci.drive.blobs.core.key))
  // hypercore console.logs conflicts; keep the expected one out of the test output.
  const log = console.log
  if (opts.quiet) console.log = () => {}
  try {
    const result = await ci.stage()
    return { ci, seeder, result }
  } finally {
    console.log = log
  }
}

async function seed(t, net, dbKey, blobsKey) {
  const store = new Corestore(tmpdir(t))
  const swarm = new Hyperswarm({ bootstrap: net.bootstrap })
  swarm.on('connection', (conn) => store.replicate(conn))
  const db = store.get({ key: dbKey })
  const blobs = store.get({ key: blobsKey })
  await db.ready()
  await blobs.ready()
  swarm.join(db.discoveryKey)
  db.download()
  blobs.download()
  defer(t, async () => {
    await swarm.destroy()
    await store.close().catch(() => {})
  })
  return { db, blobs }
}

async function reader(t, net, key) {
  const store = new Corestore(tmpdir(t))
  const swarm = new Hyperswarm({ bootstrap: net.bootstrap })
  swarm.on('connection', (conn) => store.replicate(conn))
  const drive = new Hyperdrive(store, key)
  await drive.ready()
  swarm.join(drive.discoveryKey)
  await swarm.flush()
  await withTimeout(drive.update({ wait: true }), 5000)
  defer(t, async () => {
    await swarm.destroy()
    await store.close()
  })
  return drive
}

async function testnet(t) {
  const net = await createTestnet(3)
  defer(t, () => net.destroy())
  return net
}

function target(t, files) {
  const dir = tmpdir(t)
  for (const [name, [content, mode]] of Object.entries(files)) {
    const file = path.join(dir, name)
    fs.writeFileSync(file, content)
    fs.chmodSync(file, mode)
  }
  return dir
}

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seedpod-test-'))
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function tmpfile(t, name) {
  return path.join(tmpdir(t), name)
}

// node:test runs `after` hooks in registration order; network teardown must run in REVERSE (swarms
// before the testnet they bootstrap from), or destroy() waits on a DHT that is already gone.
const stacks = new WeakMap()
function defer(t, fn) {
  let stack = stacks.get(t)
  if (!stack) {
    stack = []
    stacks.set(t, stack)
    t.after(async () => {
      while (stack.length) await stack.pop()()
    })
  }
  stack.push(fn)
}

function withTimeout(promise, ms) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)
    })
  ])
}
