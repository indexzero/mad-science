#!/usr/bin/env node
'use strict'

// Stage a directory to the drive with the pear-ci LIBRARY — the CLI is not used.
//
// Three reasons, each a failure the CLI path had:
//
//   * THE KEY STAYS OFF ARGV. The CLI only accepts --primary-key on the command line, where it is
//     visible to every process on the runner. Here it is read from the environment.
//   * NOTHING IS SCRAPED. The link is `ci.drive.core.id` and the length is `stage()`'s return
//     value, read from the objects rather than parsed out of a log line. (The scrape seedpod used
//     to do could never match: pear-ci prints two spaces before the key.)
//   * IT CANNOT HANG FOREVER. pear-ci waits for a peer twice — in ready(), catching up to the
//     snapshot's lengths, and in stage(), until a peer has replicated the new blocks — with no
//     timeout and no output. Every call is raced against a deadline, and a timeout is reported as
//     what it almost always is: nothing is seeding this drive.
//
// Usage: PEAR_PRIMARY_KEY=<hex> node stage.js --name <ns> --target <dir> --snapshot <file>
//          --storage <dir> --result <file> [--timeout-ms <n>] [--bootstrap host:port,...]
//
// --bootstrap exists for test/ (a local @hyperswarm/testnet); production uses the public DHT.
//
// Writes --result ONLY after pear-ci has synced and written the refreshed snapshot, so the
// result file existing means exactly "the drive moved and the snapshot describes it".

const fs = require('fs')
const PearCI = require('pear-ci')
const { parsePrimaryKey } = require('./derive-link.js')

const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000

function args(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]
    if (!flag.startsWith('--') || argv[i + 1] === undefined) {
      throw new Error(`bad argument near ${JSON.stringify(flag)}`)
    }
    out[flag.slice(2)] = argv[i + 1]
  }
  for (const required of ['name', 'target', 'snapshot', 'storage', 'result']) {
    if (!out[required]) throw new Error(`--${required} is required`)
  }
  return out
}

async function stage(opts) {
  const key = parsePrimaryKey(process.env.PEAR_PRIMARY_KEY)
  const timeoutMs = opts['timeout-ms'] ? Number(opts['timeout-ms']) : DEFAULT_TIMEOUT_MS
  const bootstrap = opts.bootstrap
    ? opts.bootstrap.split(',').map((hp) => {
        const [host, port] = hp.split(':')
        return { host, port: Number(port) }
      })
    : undefined
  const ci = new PearCI(key, opts.name, opts.snapshot, opts.target, opts.storage, false, {
    bootstrap
  })

  let phase = 'catching up to the previous snapshot from the network'
  let link = null
  const diffs = []
  ci.on('diff', (diff) => diffs.push({ op: diff.op, key: diff.key }))
  ci.on('mirrored', () => {
    phase = 'waiting for a peer to replicate the new blocks'
  })

  let timer = null
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `timed out after ${Math.round(timeoutMs / 1000)}s ${phase}` +
            (link ? ` for ${link}` : '') +
            '\n  pear-ci waits for another peer at both ends of a stage, so this almost always ' +
            'means nothing is seeding this drive.\n  An always-on seeder (`pear seed <link>`) is ' +
            'infrastructure, not a build step — see docs/OPERATIONS.md.'
        )
      )
    }, timeoutMs)
  })

  try {
    const result = await Promise.race([
      (async () => {
        await ci.ready()
        link = 'pear://' + ci.drive.core.id
        console.log(`staging to ${link}`)
        return ci.stage()
      })(),
      deadline
    ])
    for (const d of diffs.slice(0, 200)) console.log(`  ${d.op} ${d.key}`)
    if (diffs.length > 200) console.log(`  ... ${diffs.length - 200} more`)

    fs.writeFileSync(
      opts.result,
      JSON.stringify(
        {
          link: 'pear://' + result.key,
          length: result.length,
          changed: diffs.length,
          diffs: diffs.slice(0, 50)
        },
        null,
        2
      ) + '\n'
    )
    console.log(`staged ${'pear://' + result.key} at length ${result.length} (${diffs.length} changed)`)
  } finally {
    clearTimeout(timer)
    // Idempotent; on the timeout path the instance still holds a swarm worth letting go of.
    await ci.close().catch(() => {})
  }
}

if (require.main === module) {
  let opts
  try {
    opts = args(process.argv.slice(2))
  } catch (err) {
    console.error(`stage: ${err.message}`)
    process.exit(2)
  }
  stage(opts).then(
    () => process.exit(0),
    (err) => {
      console.error(`stage: ${err.message}`)
      process.exit(1)
    }
  )
}

module.exports = { stage }
