'use strict'

// actions/pear-publish/stage.js, run exactly as the composite runs it: a subprocess with the key
// in the environment and nothing secret on argv.

const { test } = require('node:test')
const assert = require('node:assert')
const { createRequire } = require('node:module')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const action = createRequire(path.join(__dirname, '../actions/pear-publish/package.json'))
const Corestore = action('corestore')
const Hyperswarm = action('hyperswarm')
const Hyperdrive = action('hyperdrive')
const { deriveLink } = require('../actions/pear-publish/derive-link.js')
const createTestnet = require('@hyperswarm/testnet')

const STAGE = path.join(__dirname, '../actions/pear-publish/stage.js')
const KEY_HEX = '42'.repeat(32)
const NAME = 'seedpod-stage-test'

test('stages, writes the result, and the link is the derived one', async (t) => {
  const net = await testnet(t)
  const link = await deriveLink(KEY_HEX, NAME)
  await seed(t, net, link) // the seeder must exist before stage() can finish

  const dir = tmpdir(t)
  const target = path.join(dir, 'deploy')
  fs.mkdirSync(target)
  fs.writeFileSync(path.join(target, 'app'), 'binary')

  const run = await stage(net, dir, target, { timeoutMs: 30000 })
  assert.strictEqual(run.code, 0, run.stderr)

  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'))
  assert.strictEqual(result.link, link)
  assert.ok(result.length > 0)
  assert.ok(result.changed > 0)
  assert.ok(fs.existsSync(path.join(dir, 'snapshot.json')), 'pear-ci wrote the refreshed snapshot')
})

// With nobody seeding, pear-ci would wait forever. The wrapper must stop, say why, and leave NO
// result file — the result file existing is how the workflow decides the drive moved.
test('with nothing seeding it times out with the diagnosis and writes no result', async (t) => {
  const net = await testnet(t)
  const dir = tmpdir(t)
  const target = path.join(dir, 'deploy')
  fs.mkdirSync(target)
  fs.writeFileSync(path.join(target, 'app'), 'binary')

  const run = await stage(net, dir, target, { timeoutMs: 3000 })
  assert.strictEqual(run.code, 1)
  assert.match(run.stderr, /nothing is seeding this drive/)
  assert.ok(!fs.existsSync(path.join(dir, 'result.json')))
})

test('refuses a malformed key before touching the network', async (t) => {
  const dir = tmpdir(t)
  const run = await stage({ bootstrap: [] }, dir, dir, { key: 'abc', timeoutMs: 3000 })
  assert.strictEqual(run.code, 1)
  assert.match(run.stderr, /64 hex characters/)
})

// --- harness -------------------------------------------------------------------------------

function stage(net, dir, target, { timeoutMs, key = KEY_HEX }) {
  const bootstrap = net.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')
  const argv = [
    STAGE,
    '--name', NAME,
    '--target', target,
    '--snapshot', path.join(dir, 'snapshot.json'),
    '--storage', path.join(dir, 'corestore'),
    '--result', path.join(dir, 'result.json'),
    '--timeout-ms', String(timeoutMs)
  ]
  if (bootstrap) argv.push('--bootstrap', bootstrap)
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, {
      env: { PATH: process.env.PATH, PEAR_PRIMARY_KEY: key }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

// A reader that downloads everything for the drive the link names, so stage() can complete.
async function seed(t, net, link) {
  const store = new Corestore(tmpdir(t))
  const swarm = new Hyperswarm({ bootstrap: net.bootstrap })
  swarm.on('connection', (conn) => store.replicate(conn))
  const drive = new Hyperdrive(store, link.slice('pear://'.length))
  await drive.ready()
  swarm.join(drive.discoveryKey)
  drive.core.on('append', () => {
    drive.core.download()
    drive.getBlobs().then((blobs) => blobs && blobs.core.download())
  })
  drive.core.download()
  defer(t, async () => {
    await swarm.destroy()
    await store.close()
  })
}

async function testnet(t) {
  const net = await createTestnet(3)
  defer(t, () => net.destroy())
  return net
}

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seedpod-stage-'))
  defer(t, () => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// LIFO teardown: swarms before the testnet they bootstrap from.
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
