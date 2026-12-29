import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { base64_variants, to_base64 } from 'libsodium-wrappers-sumo'
import { createTestDevice } from '../../src/test-auth.js'
import { sqlite } from './sqlite.js'

const root = mkdtempSync(join(tmpdir(), 'memry-portable-'))
const volume = join(root, 'data')
const image = `memry-sync-proof-${crypto.randomUUID()}`
const migrations = join(import.meta.dirname, '../../../../apps/sync-server/migrations')

async function seed() {
  mkdirSync(join(volume, 'objects'), { recursive: true })
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
  writeFileSync(join(volume, 'verify.pem'), await exportSPKI(publicKey))
  const db = new DatabaseSync(join(volume, 'sync.sqlite'))
  try {
    for (const name of readdirSync(migrations)
      .filter((file) => file.endsWith('.sql'))
      // oxlint-disable-next-line unicorn/no-array-sort -- ES2022 has no toSorted; filter returned a new array.
      .sort()) {
      db.exec(readFileSync(join(migrations, name), 'utf8'))
    }
    const fixture = {
      getD1: async () => sqlite(db),
      createAccessToken(userId: string, deviceId: string) {
        return new SignJWT({ sub: userId, device_id: deviceId, type: 'access' })
          .setProtectedHeader({ alg: 'EdDSA' })
          .setIssuer('memry-sync')
          .setAudience('memry-client')
          .setExpirationTime('15m')
          .sign(privateKey)
      }
    }
    const userId = crypto.randomUUID()
    const devices = []
    for (const deviceName of ['sender', 'receiver']) {
      const device = await createTestDevice(fixture, { userId, deviceName })
      devices.push({
        deviceId: device.deviceId,
        accessToken: device.accessToken,
        signingSecretKey: to_base64(device.signingSecretKey, base64_variants.ORIGINAL)
      })
    }
    return devices
  } finally {
    db.close()
  }
}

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
  await build({
    entryPoints: [join(import.meta.dirname, 'host.mjs')],
    nodePaths: [join(import.meta.dirname, '../../../../apps/sync-server/node_modules')],
    platform: 'node',
    format: 'esm',
    target: 'node24',
    bundle: true,
    outfile: join(context, 'host.mjs')
  })
  writeFileSync(
    join(context, 'Dockerfile'),
    'FROM node:24-bookworm-slim\nCOPY host.mjs /host.mjs\nCMD ["node", "/host.mjs"]\n'
  )
  docker('build', '--quiet', '-t', image, context)
  try {
    const devices = await seed()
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
