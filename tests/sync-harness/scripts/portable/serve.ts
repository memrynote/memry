import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { bundlePortableHost, seedPortableVolume } from './fixture.js'

const root = mkdtempSync(join(tmpdir(), 'memry-portable-'))
const volume = join(root, 'data')
const image = `memry-sync-proof-${crypto.randomUUID()}`

const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 60_000 }).trim()

async function start() {
  const id = docker(
    'run',
    '-d',
    '--read-only',
    '--name',
    image,
    '-p',
    '127.0.0.1::8080',
    '--mount',
    `type=bind,src=${volume},dst=/data`,
    image
  )
  const address = docker('port', id, '8080/tcp')
  if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error('Expected loopback port')
  const url = `http://${address}`
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(500) }).catch(
      () => null
    )
    if (response?.ok) {
      console.error(`Ready: container ${id.slice(0, 12)} on ${address}`)
      return url
    }
    await delay(100)
  }
  throw new Error('Container did not become ready')
}

function inventory() {
  const db = new DatabaseSync(join(volume, 'sync.sqlite'), { readOnly: true })
  try {
    const counts = db
      .prepare(`SELECT
      (SELECT COUNT(*) FROM sync_items) AS records,
      (SELECT COUNT(*) FROM crdt_updates) AS updates,
      (SELECT COUNT(*) FROM crdt_snapshots) AS snapshots,
      (SELECT COUNT(*) FROM blob_chunks) AS chunks`)
      .get()
    console.error('After docker rm:', {
      ...counts,
      files: readdirSync(join(volume, 'objects')).length
    })
  } finally {
    db.close()
  }
}

function remove() {
  docker('stop', '--time', '5', image)
  docker('rm', image)
}

async function serve() {
  const context = join(root, 'image')
  await bundlePortableHost(join(context, 'host.mjs'))
  writeFileSync(
    join(context, 'Dockerfile'),
    'FROM node:24-bookworm-slim\nCOPY host.mjs /host.mjs\nCMD ["node", "/host.mjs"]\n'
  )
  docker('build', '--quiet', '-t', image, context)
  try {
    const { sender, receiver } = await seedPortableVolume(volume)
    const devices = [sender, receiver].map(({ deviceId, accessToken, signingSecretKey }) => ({
      deviceId,
      accessToken,
      signingSecretKey: Buffer.from(signingSecretKey).toString('base64')
    }))
    try {
      const url = await start()
      process.stdout.write(`${JSON.stringify({ url, devices })}\n`)
      for await (const command of createInterface({ input: process.stdin })) {
        if (command !== 'recreate') throw new Error('Expected recreate')
        remove()
        inventory()
        const harnessUrl = await start()
        process.stdout.write(`${JSON.stringify({ harnessUrl })}\n`)
      }
    } finally {
      remove()
    }
  } finally {
    docker('image', 'rm', image)
  }
}

try {
  await serve()
} finally {
  rmSync(root, { recursive: true, force: true })
}
