import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'
import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { createTestDevice } from '../../src/test-auth.js'
import { sqlite } from './sqlite.js'

const syncServer = join(import.meta.dirname, '../../../../apps/sync-server')

export async function bundlePortableHost(outfile: string): Promise<void> {
  await build({
    entryPoints: [join(import.meta.dirname, 'host.mjs')],
    nodePaths: [join(syncServer, 'node_modules')],
    platform: 'node',
    format: 'esm',
    target: 'node24',
    bundle: true,
    outfile
  })
}

// The prototype still uses Cloud authorization. Seed only here, outside the
// host and Docker build context, until #8577 and #8578 can enroll real devices.
export async function seedPortableVolume(
  volume: string,
  { userId = crypto.randomUUID(), vaultKey }: { userId?: string; vaultKey?: Uint8Array } = {}
) {
  mkdirSync(join(volume, 'objects'), { recursive: true, mode: 0o700 })
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
  writeFileSync(join(volume, 'verify.pem'), await exportSPKI(publicKey))
  const db = new DatabaseSync(join(volume, 'sync.sqlite'))
  try {
    const migrations = join(syncServer, 'migrations')
    for (const name of readdirSync(migrations)
      .filter((file) => file.endsWith('.sql'))
      // oxlint-disable-next-line unicorn/no-array-sort -- ES2022 has no toSorted; filter returned a new array.
      .sort()) {
      db.exec(readFileSync(join(migrations, name), 'utf8'))
    }
    const fixture = {
      getD1: async () => sqlite(db),
      createAccessToken(accountId: string, deviceId: string) {
        return new SignJWT({ sub: accountId, device_id: deviceId, type: 'access' })
          .setProtectedHeader({ alg: 'EdDSA' })
          .setIssuer('memry-sync')
          .setAudience('memry-client')
          .setExpirationTime('15m')
          .sign(privateKey)
      }
    }
    const opts = vaultKey ? { userId, vaultKey } : { userId }
    return {
      sender: await createTestDevice(fixture, { ...opts, deviceName: 'sender' }),
      receiver: await createTestDevice(fixture, { ...opts, deviceName: 'receiver' })
    }
  } finally {
    db.close()
  }
}
