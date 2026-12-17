// #6829. SQLite can commit the task while only this note's Markdown write is blocked.
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { isAlive } from '../../harness/app-process'
import { dataDbPath } from '../../harness/damage'
import { invokeTest, sendTest } from '../../harness/invoke-test'
import { getNoteHandleByTitle, openNoteByTitle } from '../../harness/note-sync-helpers'
import { vaultOpen } from '../../harness/notes'
import { readWithMtime, waitForWritebackToSettle, writebackDebug } from '../../harness/seeded-note'
import { appInfo, restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

// As in memry-desktop/tests/fs_atomic.rs, allow reads but withhold FILE_SHARE_DELETE.
// The app can recheck the old bytes, but cannot rename its staged file over them.
const holdNote = `
$ErrorActionPreference = 'Stop'
$file = [IO.File]::Open($env:MEMRY_E2E_HELD_NOTE, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
try {
  [Console]::Out.WriteLine('held')
  [Console]::Out.Flush()
  if ([Console]::ReadLine() -ne 'release') { throw 'Expected release' }
} finally {
  $file.Dispose()
}
`

async function withBlockedWrite(path: string, run: (denied: RegExp) => Promise<void>) {
  if (process.platform !== 'win32') {
    const folder = dirname(path)
    const mode = statSync(folder).mode & 0o777
    try {
      chmodSync(folder, 0o555)
      await run(/the file was not written.*os error 13\b/i)
    } finally {
      chmodSync(folder, mode)
    }
    return
  }

  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', holdNote], {
    env: { ...process.env, MEMRY_E2E_HELD_NOTE: path },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true
  })
  let reply = ''
  let closed = false
  let failure: Error | undefined
  const failed = (error: Error) => {
    failure = error
  }
  child.on('error', failed)
  child.stdin.on('error', failed)
  child.stdout.on('error', failed)
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    reply += chunk
  })
  child.once('close', () => {
    closed = true
  })
  const held = () => {
    if (failure) throw failure
    if (closed || child.exitCode !== null || child.signalCode !== null)
      throw new Error('PowerShell released the note before the recovery check finished')
    return reply.trim() === 'held'
  }
  const waitForClose = () => pollUntil(() => closed, { timeoutMs: 5_000 })
  try {
    if (!(await pollUntil(held))) throw new Error('Timed out waiting for the note handle')
    await run(/the file was not written.*os error (?:5|32)\b/i)
    held()
  } finally {
    if (!closed) child.stdin.end('release\n')
    if (!(await waitForClose())) {
      child.kill()
      await waitForClose()
      failure = new Error('Timed out releasing the note handle')
    }
  }
  if (failure) throw failure
  expect(child.exitCode).toBe(0)
}

// Observe the real quit before calling restart, whose cleanup can otherwise force-kill an app.
async function quit(app: TauriApp): Promise<void> {
  await sendTest(app, 'e2e_request_quit')
  await expect.poll(() => isAlive(app.pid), { timeout: 15_000 }).toBe(false)
  expect(await app.exited).toBe(0)
}

// Read only after the app exits. The property panel alone cannot distinguish a stale file
// from a task update that never committed.
function savedStatus(vault: string, id: string) {
  const db = new DatabaseSync(dataDbPath(vault), { readOnly: true })
  try {
    const row = db
      .prepare(
        `SELECT json_extract(payload, '$.properties.Status') AS status,
           EXISTS(SELECT 1 FROM meta WHERE key = 'vault.owed_task_status:' || item_id) AS pending
         FROM sync_items WHERE item_type = 'note' AND item_id = ?`
      )
      .get(id)
    return { status: row?.status, pending: row?.pending }
  } finally {
    db.close()
  }
}

test('a blocked task header write recovers on relaunch and the second reopen is quiet (#6829)', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  await invoke(page, 'notes_ensure_property_definition', { name: 'Status', kind: 'status' })
  const title = 'Task header recovery'
  const folder = join(testVaultPath, 'notes', 'header-recovery')
  mkdirSync(folder)
  const path = join(folder, `${title}.md`)
  const initial = '---\nStatus: Not started\n---\nKeep this paragraph.\n'
  writeFileSync(path, initial)
  const note = await getNoteHandleByTitle(page, title)
  const project = await invoke<{ project: { id: string } }>(page, 'tasks_project_create', {
    input: { name: 'Header recovery' }
  })
  const projectId = project.project.id
  const statuses = await invoke<{ name: string; id: string }[]>(page, 'tasks_status_list', {
    projectId
  })
  const progress = statuses.find((s) => s.name === 'In Progress')
  if (!progress) throw new Error('The new project has no In Progress status')
  const { task } = await invoke<{ task: { id: string } }>(page, 'tasks_create', {
    input: { projectId, title: 'Review', sourceNoteId: note.id }
  })
  const held = initial + `\n- [ ] Review {task:${task.id}}\n`
  writeFileSync(path, held)
  const file = await invokeTest<{ contentHash: string }>(app, 'e2e_vault_read_file', {
    path: `notes/header-recovery/${title}.md`
  })
  await expect
    .poll(async () => {
      const rows = await invokeTest<{ noteId: string; contentHash: string }[]>(
        app,
        'e2e_vault_note_files'
      )
      return rows.find((row) => row.noteId === note.id)?.contentHash
    })
    .toBe(file.contentHash)

  const taskStatus = async () =>
    (await invoke<{ statusId: string }>(page, 'tasks_get', { id: task.id })).statusId
  const panel = async () => {
    const properties = await invoke<{ name: string; value: string }[]>(page, 'properties_get', {
      entityId: note.id
    })
    return properties.find((p) => p.name === 'Status')?.value
  }
  expect(await panel()).toBe('Not started')
  await withBlockedWrite(path, async (denied) => {
    // This status transition leaves the checkbox open. No body change can trigger recovery.
    const update = await invoke<{ success: boolean }>(page, 'tasks_update', {
      input: { id: task.id, statusId: progress.id }
    })
    expect(update.success).toBe(true)
    expect(await taskStatus()).toBe(progress.id)
    await expect.poll(async () => (await writebackDebug(app, note.id))?.lastError).toMatch(denied)
    await quit(app)
    expect(readFileSync(path, 'utf8')).toBe(held)
    expect(savedStatus(testVaultPath, note.id)).toEqual({ status: 'In Progress', pending: 1 })
  })

  const expected = held.replace('Status: Not started', 'Status: In Progress')
  for (const first of [true, false]) {
    const pid = app.pid
    const before = readWithMtime(path)
    await restart(app)
    expect((await appInfo(app)).pid).not.toBe(pid)
    await vaultOpen(page)
    if (first) await waitForWritebackToSettle(app, note.id)
    expect(readFileSync(path, 'utf8')).toBe(expected)
    expect(await taskStatus()).toBe(progress.id)
    expect(await panel()).toBe('In Progress')
    await openNoteByTitle(page, title)
    await expect(page.getByRole('list', { name: 'Properties list' }).first()).toContainText(
      'In Progress'
    )
    await quit(app)
    expect(savedStatus(testVaultPath, note.id)).toEqual({ status: 'In Progress', pending: 0 })
    expect(readFileSync(path, 'utf8')).toBe(expected)
    if (!first) expect(readWithMtime(path)).toEqual(before)
  }
})
