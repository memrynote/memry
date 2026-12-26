import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'

import {
  CLOSED_PORT,
  appKeychainItems,
  offlineEnv,
  rewriteProfile,
  runtimeConfig,
  staysOffline,
  validateLoopbackTelemetryEndpoint
} from './rehearse-first-launch.mjs'

const profile = path.join('/', 'Users', 'k', 'Library', 'Application Support', 'memrynote')
const work = path.join('/', 'Users', 'k', 'Documents', 'Work')
const other = path.join('/', 'Volumes', 'Ext', 'Other')
const out = path.join('/', 'tmp', 'rehearsal')
const paths = {
  profile,
  profileCopy: path.join(out, 'profile'),
  vaults: new Map([[work, path.join(out, 'vaults', '1-Work')]])
}

const config = (extra = {}) => ({
  currentVault: work,
  vaults: [
    { path: work, name: 'Work', vaultUuid: 'u-1' },
    { path: other, name: 'Other' },
    { path: path.join(profile, 'Sandbox'), name: 'Sandbox' }
  ],
  locale: 'tr',
  ...extra
})

test('the copy names only the copies, the Sandbox inside the profile copy', () => {
  const journal = {
    writtenAt: 1,
    entries: [
      { absolutePath: path.join(work, 'notes', 'a.md'), content: 'a', sha256: 'x' },
      { absolutePath: path.join(other, 'b.md'), content: 'b', sha256: 'y' }
    ]
  }
  const result = rewriteProfile(config(), journal, paths)
  assert.deepEqual(result.config, {
    currentVault: path.join(out, 'vaults', '1-Work'),
    vaults: [
      { path: path.join(out, 'vaults', '1-Work'), name: 'Work', vaultUuid: 'u-1' },
      { path: path.join(out, 'profile', 'Sandbox'), name: 'Sandbox' }
    ],
    locale: 'tr'
  })
  assert.equal(
    result.journal.entries[0].absolutePath,
    path.join(out, 'vaults', '1-Work', 'notes', 'a.md')
  )
  // Outside every copied vault: the replay counts it `otherVault` and writes nothing.
  assert.equal(result.journal.entries[1].absolutePath, path.join(other, 'b.md'))
})

test('a current vault that was not copied is cleared', () => {
  const result = rewriteProfile(config({ currentVault: other }), null, paths)
  assert.equal(result.config.currentVault, null)
  assert.equal(result.journal, null)
})

test('any other key that still names a real vault or the profile stops the rehearsal', () => {
  for (const leak of [work, path.join(work, 'x'), path.join(profile, 'crdt-stores')]) {
    assert.throws(
      () => rewriteProfile(config({ futureSetting: { dir: leak } }), null, paths),
      /a real path is left/
    )
  }
})

test('a vault whose name only starts like a copied one is not taken for it', () => {
  const sibling = `${work} 2`
  const result = rewriteProfile(
    config({ vaults: [{ path: work }, { path: sibling }], currentVault: sibling }),
    null,
    paths
  )
  assert.deepEqual(
    result.config.vaults.map((v) => v.path),
    [path.join(out, 'vaults', '1-Work')]
  )
  assert.equal(result.config.currentVault, null)
})

/** A `security dump-keychain` block (attributes only), as macOS prints one item. */
const item = (cls, svce, acct) => `keychain: "/Users/k/Library/Keychains/login.keychain-db"
version: 512
class: ${cls}
attributes:
    0x00000007 <blob>=${svce}
    "acct"<blob>=${acct}
    "cdat"<timedate>=0x32303236313231323130303030305A00  "20261212100000Z\\000"
    "svce"<blob>=${svce}
`

test("the dump lists this app's items of every service it writes, and nothing else", () => {
  const dump = [
    item('"genp"', '"com.memrynote.memry"', '"master-key"'),
    item('"genp"', '"com.memrynote.memry.calendar.google"', '"refresh"'),
    // A non-ASCII account prints as hex: `tökén`.
    item('"genp"', '"com.memrynote.memry.readwise"', '0x74C3B66BC3A96E  "t\\303\\266k\\303\\251n"'),
    item('"genp"', '"com.memrynote.memryx"', '"other"'),
    item('"genp"', '"com.memry.sync"', '"master-key"'),
    item('"genp"', '0x6EC3A9  "n\\303\\251"', '"x"'),
    item('"inet"', '"com.memrynote.memry"', '"web"'),
    item('"genp"', '<NULL>', '<NULL>')
  ].join('')
  assert.deepEqual(
    [...appKeychainItems(dump)],
    [
      'com.memrynote.memry\0master-key',
      'com.memrynote.memry.calendar.google\0refresh',
      'com.memrynote.memry.readwise\0tökén'
    ]
  )
})

test('only a non-production runtime config line on the closed port passes', () => {
  assert.equal(runtimeConfig('[info] starting\n'), null)
  assert.deepEqual(
    runtimeConfig(`x [INFO] Config: runtime config: env development, sync server ${CLOSED_PORT}\n`),
    { env: 'development', syncServer: CLOSED_PORT }
  )
  assert.deepEqual(
    runtimeConfig('runtime config: env production, sync server https://sync.memrynote.com'),
    { env: 'production', syncServer: 'https://sync.memrynote.com' }
  )
})

test('only a build that is not production and syncs to the closed port stays offline', () => {
  assert.equal(staysOffline({ env: 'development', syncServer: CLOSED_PORT }), true)
  assert.equal(staysOffline({ env: 'staging', syncServer: CLOSED_PORT }), true)
  assert.equal(staysOffline({ env: 'production', syncServer: CLOSED_PORT }), false)
  assert.equal(staysOffline({ env: 'staging', syncServer: 'https://staging.example' }), false)
  assert.equal(staysOffline({ env: 'development', syncServer: `${CLOSED_PORT}0` }), false)
})

test('opt-in telemetry endpoint stays loopback-only and defaults stay strictly offline', () => {
  const dirs = { appData: '/tmp/a', profile: '/tmp/p', logs: '/tmp/l' }
  const defaultEnv = offlineEnv(dirs)
  assert.equal(defaultEnv.SYNC_SERVER_URL, CLOSED_PORT)
  assert.equal(defaultEnv.TELEMETRY_ENDPOINT, CLOSED_PORT)
  assert.equal(defaultEnv.MEMRY_TELEMETRY_ENABLED, 'false')

  const localUrl = 'http://127.0.0.1:43123/telemetry/batch'
  const optInEnv = offlineEnv(dirs, { telemetryEndpoint: localUrl })
  assert.equal(optInEnv.SYNC_SERVER_URL, CLOSED_PORT)
  assert.equal(optInEnv.TELEMETRY_ENDPOINT, localUrl)
  assert.equal(optInEnv.MEMRY_TELEMETRY_ENABLED, 'true')

  assert.equal(
    validateLoopbackTelemetryEndpoint('http://localhost:8787/telemetry/batch'),
    'http://localhost:8787/telemetry/batch'
  )
  assert.throws(
    () => validateLoopbackTelemetryEndpoint('https://sync.memrynote.com/telemetry/batch'),
    /loopback http/
  )
  assert.throws(
    () => validateLoopbackTelemetryEndpoint('https://127.0.0.1:43123/telemetry/batch'),
    /loopback http/
  )
  assert.throws(() => validateLoopbackTelemetryEndpoint('not-a-url'), /valid loopback/)
})
