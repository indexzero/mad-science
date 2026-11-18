#!/usr/bin/env node
'use strict'

// Derive the pear:// link that pear-ci WILL stage to -- offline, before any network access.
//
// Why this exists: the drive link is a pure function of (primary key, namespace). pear-ci only
// reveals it after it has opened the swarm, and by then a mis-wired key or a changed namespace has
// already started writing to the wrong drive. Computing it first lets the stage job refuse BEFORE
// touching the network when the link disagrees with the `upgrade` field compiled into the binaries.
//
// The construction below is pear-ci's own (index.js, `_open`), line for line:
//
//   new Corestore(storage, { primaryKey, unsafe: true })
//   new Hyperdrive(store.namespace(name))
//   drive.core.id
//
// Same corestore and hyperdrive versions as pear-ci, by lockfile (package.json pins them to exactly
// what pear-ci resolves). test/derive-link.test.js asserts this equals the key pear-ci stages to.
//
// CLI:  PEAR_PRIMARY_KEY=<64 hex> node derive-link.js <namespace>
//       Prints `pear://<id>` and nothing else. Usable locally for the key ceremony.

const fs = require('fs')
const os = require('os')
const path = require('path')
const Corestore = require('corestore')
const Hyperdrive = require('hyperdrive')

function parsePrimaryKey(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    // A wrong-length key derives a DIFFERENT drive -- a publish that succeeds to an address nobody
    // is listening on. Name it precisely rather than let it through.
    throw new Error('primary key must be exactly 64 hex characters (32 bytes)')
  }
  return Buffer.from(hex, 'hex')
}

async function deriveLink(primaryKey, name) {
  if (!Buffer.isBuffer(primaryKey)) primaryKey = parsePrimaryKey(primaryKey)
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('namespace is required (with the primary key it determines the drive link)')
  }
  // Throwaway storage. No swarm is ever created, so nothing here can reach the network.
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'seedpod-derive-'))
  const store = new Corestore(dir, { primaryKey, unsafe: true })
  try {
    const drive = new Hyperdrive(store.namespace(name))
    await drive.ready()
    const link = 'pear://' + drive.core.id
    await drive.close()
    return link
  } finally {
    await store.close()
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

module.exports = { deriveLink, parsePrimaryKey }

if (require.main === module) {
  const name = process.argv[2]
  deriveLink(process.env.PEAR_PRIMARY_KEY, name).then(
    (link) => console.log(link),
    (err) => {
      console.error(`derive-link: ${err.message}`)
      process.exitCode = 1
    }
  )
}
