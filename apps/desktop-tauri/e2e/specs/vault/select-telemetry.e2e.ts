import { mkdirSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { removeDir } from '../../harness/remove-dir'
import { gracefulClose, restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke, type SelectResponse, vaultStatus } from '../../harness/vault-commands'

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
test.use({ syncServerUrl: url, extraEnv: { TELEMETRY_ENDPOINT: `${url}/telemetry/batch` } })

function shipped() {
  return events.map(({ id: _id, occurredAt: _occurredAt, ...event }) => event)
}

const event = (action: 'created' | 'opened', source: 'select' | 'create') => ({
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

test('first selections report creation before open, and only successful user actions count', async ({
  app,
  page
}) => {
  const root = mkdtempSync(join(tmpdir(), 'memry-select-telemetry-'))
  const direct = join(root, 'Direct')
  const picked = join(root, 'Picked')
  const disabled = join(root, 'Disabled')
  for (const path of [direct, picked, disabled]) mkdirSync(path)
  try {
    await invoke(page, 'telemetry_set_enabled', { enabled: true })
    // Restart with telemetry already enabled so a startup event cannot hide behind opt-out.
    await restart(app)
    expect((await vaultStatus(page)).isOpen).toBe(true)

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
    await gracefulClose(app)
    expect(shipped()).toEqual([])
  } finally {
    removeDir(root)
  }
})
