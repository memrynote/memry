import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeStateVector } from 'yjs'

import type { TaskListItemView, TaskMutation } from '../../../src/generated/bindings'
import { waitForAppReady } from '../../harness/app-helpers'
import { notesAtPath, POLL_INTERVALS, uploadQueue } from '../../harness/attachment-sync'
import { invokeTest } from '../../harness/invoke-test'
import {
  goOffline,
  goOnline,
  readCrdtPendingCount,
  readSyncStatus,
  syncBothAndWait,
  waitForSyncOffline,
  waitForSyncOnline
} from '../../harness/network-control'
import {
  appendToNoteBody,
  createNoteWithBody,
  expectNoteBody,
  getCrdtDocBodyById,
  getNoteFileBodyById,
  normalizeBodyText,
  openNoteByHandle
} from '../../harness/note-sync-helpers'
import { getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { createTaskProject } from '../../harness/tasks'
import { appInfo, restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { invoke, vaultStatus } from '../../harness/vault-commands'
import { expect, markPhase, test } from './a7-link'

const poll = { timeout: 60_000, intervals: POLL_INTERVALS }
const imagePath = 'sources/a7.png'
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

// Ask the already-open editor for its vector without replacing its update subscription.
async function vector(page: Page, id: string) {
  const bytes = await page.evaluate(async (noteId: string) => {
    const raw = await window.__TAURI__.core.invoke('crdt_sync_step_1', new Uint8Array([0]), {
      headers: { 'x-memry-meta': JSON.stringify({ noteId }) }
    })
    const frame = raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw
    if (!(frame instanceof Uint8Array)) throw new Error('Expected a binary CRDT response')
    const end = 4 + new DataView(frame.buffer, frame.byteOffset, 4).getUint32(0, false)
    const header: unknown = JSON.parse(new TextDecoder().decode(frame.subarray(4, end)))
    if (
      !header ||
      typeof header !== 'object' ||
      !('diffLength' in header) ||
      typeof header.diffLength !== 'number' ||
      !Number.isSafeInteger(header.diffLength) ||
      header.diffLength <= 0 ||
      end + header.diffLength >= frame.length
    ) {
      throw new Error('Missing CRDT diff or state vector')
    }
    return Array.from(frame.subarray(end + header.diffLength))
  }, id)
  const clocks = [...decodeStateVector(Uint8Array.from(bytes))].toSorted(([a], [b]) => a - b)
  expect(clocks.length).toBeGreaterThan(0)
  return clocks
}

async function expectDrained(app: TauriApp, page: Page) {
  await expect
    .poll(async () => {
      const { status, pendingCount } = await readSyncStatus(page)
      return {
        status,
        pendingCount,
        bodies: await readCrdtPendingCount(app),
        uploads: await uploadQueue(app),
        debts: await invokeTest(app, 'e2e_crdt_body_debts')
      }
    }, poll)
    .toEqual({ status: 'idle', pendingCount: 0, bodies: 0, uploads: [], debts: [] })
}

test('offline note edits, task and PNG converge and survive both app restarts', async ({
  app,
  appB,
  page,
  pageB,
  testVaultPath,
  vaultPathB,
  link,
  bootstrappedSyncPair: _bootstrappedSyncPair
}) => {
  test.setTimeout(600_000)
  markPhase('test:enter')
  const peers = [
    { instance: app, view: page, root: testVaultPath },
    { instance: appB, view: pageB, root: vaultPathB }
  ] as const
  expect(app.device).not.toBe(appB.device)
  expect(testVaultPath).not.toBe(vaultPathB)
  expect(app.control.appDataDir).not.toBe(appB.control.appDataDir)
  const build = { version: '2026.1218.1', buildKind: 'e2e', syncServerUrl: link.url }
  for (const { instance, view } of peers) {
    expect(await appInfo(instance)).toMatchObject(build)
    await waitForSyncOnline(view, 60_000)
  }
  markPhase('test:online')

  const title = 'A7 field notes'
  const initial = 'shared note from A'
  const first = 'first offline edit'
  const second = 'second offline edit'
  const edited = [initial, first, second].join('\n\n')
  const projectId = await createTaskProject(page, 'A7 survey')
  const note = await createNoteWithBody(page, title, initial)
  const source = await getNote(page, note.id)
  if (!source?.path.endsWith('.md')) throw new Error('Missing source markdown path')
  const { path } = source
  await syncBothAndWait(page, pageB, 60_000)
  await openNoteByHandle(pageB, note)
  markPhase('test:note-opened-b')

  async function checkNote({ instance, view, root }: (typeof peers)[number], body: string) {
    await expectNoteBody(view, body)
    await expect
      .poll(async () => {
        const value = await getCrdtDocBodyById(instance, note.id)
        return value === null ? null : normalizeBodyText(value)
      }, poll)
      .toBe(body)
    await expect
      .poll(async () => {
        const value = await getNoteFileBodyById(view, note.id)
        return value === null ? null : normalizeBodyText(value)
      }, poll)
      .toBe(body)
    expect(await getNote(view, note.id)).toMatchObject({ id: note.id, title, path })
    await expect
      .poll(
        () =>
          normalizeBodyText(
            readFileSync(join(root, path), 'utf8')
              .replace(/\r\n/g, '\n')
              .replace(/^---\n[\s\S]*?\n---\n+/, '')
          ),
        poll
      )
      .toBe(body)
  }

  for (const peer of peers) {
    await checkNote(peer, initial)
    await expectDrained(peer.instance, peer.view)
  }
  const baseline = await vector(page, note.id)
  await expect.poll(() => vector(pageB, note.id), poll).toEqual(baseline)
  markPhase('test:baseline-ok')

  await link.cut()
  await goOffline(app, appB)
  await Promise.all([waitForSyncOffline(page), waitForSyncOffline(pageB)])
  markPhase('test:offline')

  const input = {
    projectId,
    title: 'A7 inspect the sample',
    description: 'Compare the red and blue markers',
    priority: 2
  }
  const created = await invoke<TaskMutation>(page, 'tasks_create', { input })
  if (!created.success || !created.task?.id)
    throw new Error(created.error ?? 'Task creation failed')
  const task = { id: created.task.id, ...input }
  const readTask = (view: Page) =>
    invoke<TaskListItemView | null>(view, 'tasks_get', { id: task.id })
  expect(await readTask(page)).toMatchObject(task)
  await expect.poll(async () => (await readSyncStatus(page)).pendingCount, poll).toBeGreaterThan(0)

  mkdirSync(join(testVaultPath, 'sources'), { recursive: true })
  writeFileSync(join(testVaultPath, imagePath), png, { flag: 'wx' })
  await expect.poll(async () => (await notesAtPath(app, imagePath)).length, poll).toBe(1)
  const [file] = await notesAtPath(app, imagePath)
  if (!file?.id) throw new Error('Missing file-note identity')
  expect(file.attachmentId).toBeNull()
  expect(readFileSync(join(testVaultPath, imagePath)).equals(png)).toBe(true)
  markPhase('test:png-queued')

  await appendToNoteBody(page, first)
  await appendToNoteBody(page, second)
  await checkNote(peers[0], edited)
  await expect.poll(() => readCrdtPendingCount(app), poll).toBeGreaterThan(0)
  const editedVector = await vector(page, note.id)
  expect(editedVector).not.toEqual(baseline)
  await checkNote(peers[1], initial)
  expect(await vector(pageB, note.id)).toEqual(baseline)
  expect(await readTask(pageB)).toBeNull()
  expect(await notesAtPath(appB, imagePath)).toEqual([])
  expect(existsSync(join(vaultPathB, imagePath))).toBe(false)
  const offline = await readSyncStatus(page)
  expect(offline.status).toBe('offline')
  expect(offline.pendingCount).toBeGreaterThan(0)
  expect(await readSyncStatus(pageB)).toMatchObject({ status: 'offline', pendingCount: 0 })
  markPhase('test:offline-verified')

  await link.restore()
  await goOnline(app, appB)
  await Promise.all([waitForSyncOnline(page, 60_000), waitForSyncOnline(pageB, 60_000)])
  markPhase('test:online-restored')
  await expect
    .poll(
      async () => {
        await syncBothAndWait(page, pageB, 60_000)
        return existsSync(join(vaultPathB, imagePath))
      },
      { timeout: 180_000, intervals: POLL_INTERVALS }
    )
    .toBe(true)
  const [uploaded] = await notesAtPath(app, imagePath)
  if (!uploaded?.attachmentId) throw new Error('Missing uploaded PNG attachment id')
  const expectedFile = { id: file.id, attachmentId: uploaded.attachmentId }

  async function verifyPair() {
    await syncBothAndWait(page, pageB, 60_000)
    for (const peer of peers) {
      const { instance, view, root } = peer
      await checkNote(peer, edited)
      await expect.poll(() => readTask(view), poll).toMatchObject(task)
      await expect.poll(() => notesAtPath(instance, imagePath), poll).toEqual([expectedFile])
      await expect.poll(() => readFileSync(join(root, imagePath)).equals(png), poll).toBe(true)
      await expect.poll(() => vector(view, note.id), poll).toEqual(editedVector)
      await expectDrained(instance, view)
    }
  }

  await verifyPair()
  markPhase('test:verified-1')
  for (const { instance, view, root } of peers) {
    const { pid, exited } = instance
    await restart(instance)
    expect(await exited).toBe(0)
    expect(instance.pid).not.toBe(pid)
    // restart reloads the existing executor's session. Verify the fixture page reaches it.
    expect(await appInfo(instance)).toMatchObject({ ...build, pid: instance.pid })
    await waitForAppReady(view, 60_000)
    await expect.poll(() => vaultStatus(view), poll).toMatchObject({ isOpen: true, path: root })
    await waitForSyncOnline(view, 60_000)
    await openNoteByHandle(view, note)
  }
  await verifyPair()
  markPhase('test:verified-2')
})
