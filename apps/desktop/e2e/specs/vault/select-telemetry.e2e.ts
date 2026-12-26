import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

import { browser } from '@wdio/globals'

import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { removeDir } from '../../harness/remove-dir'
import { type TauriApp, dispose, fresh, restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import {
  invoke,
  type SelectResponse,
  vaultList,
  vaultStatus,
  type VaultStatus
} from '../../harness/vault-commands'

const events: Record<string, unknown>[] = []
const server = createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => {
    body += chunk
  })
  request.on('end', () => {
    if (request.url === '/telemetry/batch') {
      const batch: { events: Record<string, unknown>[] } = JSON.parse(body)
      events.push(
        ...batch.events.filter(({ name }) => name === 'vault_created' || name === 'vault_opened')
      )
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ accepted: batch.events.length }))
    } else {
      response.writeHead(404).end()
    }
  })
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
server.unref()
const address = server.address()
if (!address || typeof address === 'string') throw new Error('No loopback telemetry address')
const url = `http://127.0.0.1:${address.port}`
const telemetryEndpoint = `${url}/telemetry/batch`
test.use({ syncServerUrl: url, extraEnv: { TELEMETRY_ENDPOINT: telemetryEndpoint } })

function shipped() {
  return events.map(({ id: _id, occurredAt: _occurredAt, ...event }) => event)
}

const event = (action: 'created' | 'opened', source: 'auto' | 'select' | 'create' | 'switch') => ({
  name: `vault_${action}`,
  surface: 'vault',
  action,
  source,
  result: 'success'
})
const created = event('created', 'select')
const opened = event('opened', 'select')

async function flushThrough(page: Page, last: typeof opened) {
  await expect
    .poll(
      async () => {
        await invoke(page, 'telemetry_flush')
        return events.some(({ name, source }) => name === last.name && source === last.source)
      },
      { timeout: 30_000 }
    )
    .toBe(true)
}

const select = (page: Page, path: string | null) =>
  invoke<SelectResponse>(page, 'vault_select', { path })

/** The selected folders, removed only after the app quits: Windows refuses to delete a vault the
 * app still holds open. */
const selectTest = test.extend<{ root: string; app: TauriApp }>({
  root: async (_deps, use) => {
    const root = mkdtempSync(join(tmpdir(), 'memry-select-telemetry-'))
    try {
      await use(root)
    } finally {
      removeDir(root)
    }
  },
  // `root` first: fixtures tear down in reverse, so the app quits before its folders go.
  app: async ({ root: _root, app }, use) => use(app)
})

selectTest(
  'startup reports an automatic open and first selections report creation before open',
  async ({ app, page, root }) => {
    const direct = join(root, 'Direct')
    const picked = join(root, 'Picked')
    const disabled = join(root, 'Disabled')
    for (const path of [direct, picked, disabled]) mkdirSync(path)
    await invoke(page, 'telemetry_set_enabled', { enabled: true })
    await restart(app)
    expect((await vaultStatus(page)).isOpen).toBe(true)
    const autoOpened = event('opened', 'auto')
    await flushThrough(page, autoOpened)
    expect(shipped()).toEqual([autoOpened])
    events.length = 0

    expect((await select(page, join(root, 'missing'))).success).toBe(false)
    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'OpenFolder', paths: [] })
    expect((await select(page, null)).success).toBe(false)

    expect((await select(page, direct)).success).toBe(true)
    await flushThrough(page, opened)
    expect(shipped()).toEqual([created, opened])
    events.length = 0

    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'OpenFolder', paths: [picked] })
    expect((await select(page, null)).success).toBe(true)
    await flushThrough(page, opened)
    expect(shipped()).toEqual([created, opened])
    events.length = 0

    expect((await select(page, direct)).success).toBe(true)
    await flushThrough(page, opened)
    expect(shipped()).toEqual([opened])
    events.length = 0

    const explicit = await invoke<SelectResponse>(page, 'vault_create', {
      parentPath: root,
      name: 'Explicit'
    })
    expect(explicit.success).toBe(true)
    await flushThrough(page, event('created', 'create'))
    expect(shipped().toSorted((a, b) => String(a.name).localeCompare(String(b.name)))).toEqual([
      event('created', 'create'),
      event('opened', 'create')
    ])
    events.length = 0

    await invoke(page, 'telemetry_set_enabled', { enabled: false })
    expect((await select(page, disabled)).success).toBe(true)
    await restart(app)
    expect(shipped()).toEqual([])
    expect((await invoke<{ enabled: boolean }>(page, 'telemetry_get_settings')).enabled).toBe(false)

    await invoke(page, 'telemetry_set_enabled', { enabled: true })
    expect((await invoke<SelectResponse>(page, 'vault_switch', { path: direct })).success).toBe(
      true
    )
    const switched = event('opened', 'switch')
    await flushThrough(page, switched)
    expect(shipped()).toEqual([switched])
  }
)

const electronSchema = fileURLToPath(
  new URL('../../../../../crates/memry-desktop/tests/fixtures/electron-schema/', import.meta.url)
)

function seedStray(stray: string): void {
  const memry = join(stray, '.memry')
  mkdirSync(memry, { recursive: true })
  for (const [name, dir] of [
    ['data.db', 'drizzle-data'],
    ['index.db', 'drizzle-index']
  ]) {
    const schema = join(electronSchema, dir)
    const { entries }: { entries: { tag: string; when: number }[] } = JSON.parse(
      readFileSync(join(schema, 'meta', '_journal.json'), 'utf8')
    )
    const db = new DatabaseSync(join(memry, name))
    try {
      db.exec(
        'CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text, created_at numeric)'
      )
      const record = db.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
      for (const { tag, when } of entries) {
        db.exec(readFileSync(join(schema, `${tag}.sql`), 'utf8'))
        record.run(tag, when)
      }
      if (name === 'data.db') {
        db.prepare(
          'INSERT INTO vault_metadata (id, vault_uuid, created_at, updated_at) VALUES (?, ?, ?, ?)'
        ).run('singleton', '4a5b6c7d-0000-4000-8000-0000000000cc', 1, 1)
      }
    } finally {
      db.close()
    }
  }
  writeFileSync(join(stray, 'note.md'), '# An existing Electron note\n')
}

const moveTest = test.extend<{ stray: string; app: TauriApp }>({
  stray: async (_deps, use) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'memry-e2e-stray-')))
    try {
      const profile = join(root, 'electron')
      mkdirSync(profile)
      writeFileSync(join(profile, 'memry-config.json'), '{"vaults":[],"currentVault":null}')
      await use(join(root, 'Stray'))
    } finally {
      removeDir(root)
    }
  },
  // A known vault keeps the first-run wizard away, and the forced picker offers the move.
  app: async ({ stray, testVaultPath }, use) => {
    const app = await fresh(browser as never, {
      testVaultPath,
      syncServerUrl: url,
      extraEnv: {
        MEMRY_ELECTRON_PROFILE_DIR: join(stray, '..', 'electron'),
        MEMRY_FORCE_VAULT_PICKER: '1',
        TELEMETRY_ENDPOINT: telemetryEndpoint
      }
    })
    try {
      await use(app)
    } finally {
      await dispose(app)
    }
  }
})

moveTest(
  'moving an unregistered Electron vault reports only opened/select',
  async ({ app, page, stray }) => {
    events.length = 0
    expect(existsSync(join(app.dirs.appDataDir, 'electron-import.json'))).toBe(true)
    seedStray(stray)
    expect((await vaultList(page)).vaults.map(({ path }) => path)).not.toContain(stray)
    expect((await vaultStatus(page)).isOpen).toBe(false)
    await invoke(page, 'telemetry_set_enabled', { enabled: true })

    await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'OpenFolder', paths: [stray] })
    await page.getByText('Open folder as vault', { exact: true }).click()
    const move = page.getByRole('button', { name: 'Move this vault now' })
    await expect(move).toBeVisible()
    expect(
      await invoke<VaultStatus & { notMoved: string }>(page, 'vault_get_status')
    ).toMatchObject({
      isOpen: false,
      notMoved: stray
    })
    const core = join(stray, '.memry', 'core', 'data.db')
    expect(existsSync(core)).toBe(false)

    await move.click()
    await flushThrough(page, opened)
    expect(await vaultStatus(page)).toMatchObject({ isOpen: true, path: stray })
    expect(existsSync(core)).toBe(true)
    expect(shipped()).toEqual([opened])
  }
)
