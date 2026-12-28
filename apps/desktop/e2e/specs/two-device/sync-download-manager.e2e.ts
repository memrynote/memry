// Port of apps/desktop/tests/e2e/sync-download-manager.e2e.ts (#1829 / #1830). Device A uploads a
// three-chunk attachment; device B downloads it with the transport cut while the transfer is in
// flight. Asserted against real bytes on real disk:
//
//   STREAMS TO DISK: while the transfer is broken, the verified chunk sits in a `.mrypart` file
//   next to the destination with its resume sidecar (`memry-core` `sync/attachments/resume.rs`).
//   SURVIVES AN ABANDONED TRANSFER: the cut outlasts one call's retry ladder, so the call fails
//   and the download queue re-drives it (`sync/attachments/queue.rs` `Retry::Network`); the
//   verified chunk and its sidecar are still there for the next call.
//   RESUMES, never restarts: the chunk that landed before the cut is never requested again.
//   DOES NOT RE-APPLY THE NOTE: the failed and re-driven transfer leaves the note record alone.
//
// Electron's `syncAttachments.download({ attachmentId, targetPath })` has no Tauri command: the
// renderer downloads a note's files on open through `sync_download_note_files`, which queues each
// one as an interactive download into `attachments/<noteId>/`. That is the transfer driven here,
// so B's partial sits in that folder. Electron's `syncAttachments.upload` is A's outbox: the
// attachment uploads once the note's body embeds it. Electron turned B's eager downloads off so
// one transfer runs; B does the same here, and the fault rule also matches only B's requests.
//
// Electron's second test was `test.fail`: a cut 64 KiB into a chunk's body surfaced outside its
// `NetworkError` wrapping (`attachments.ts` `downloadChunk` reading `resp.arrayBuffer()` outside
// `binaryFetch`'s try/catch), so the prefix was deleted and the queue dropped the item. The core
// classifies a body read failure as a transport error and keeps the partial (`download.rs`
// module doc), so here that test asserts the correct behaviour and runs on every platform.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { bootstrapSyncDevice, expect, test } from '../../fixtures/sync-proxy-fixtures'
import { waitForAppReady } from '../../harness/app-helpers'
import { attachmentReferences, serverChunks, syncNow } from '../../harness/attachment-sync'
import { createNote, getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import type { SharedSyncBootstrap } from '../../harness/sync-backend'
import type { SyncProxy } from '../../harness/sync-proxy'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

/** The proxied chunk route (`memry-core` `protocol/attachments.rs` `fetch_chunk_proxied`). */
const CHUNK_PATH_PREFIX = '/sync/attachments/chunks/'

// `memry-core` `protocol/attachment_upload.rs` `DEFAULT_CHUNK_SIZE`.
const CHUNK_BYTES = 8 * 1024 * 1024
const LAST_CHUNK_BYTES = 512 * 1024
const FILE_BYTES = CHUNK_BYTES * 2 + LAST_CHUNK_BYTES // three chunks: 8 MiB, 8 MiB, 512 KiB
const EXPECTED_CHUNKS = 3
const CHUNK_SIZES = [CHUNK_BYTES, CHUNK_BYTES, LAST_CHUNK_BYTES] as const
const CHUNK_ENDS = [CHUNK_BYTES, CHUNK_BYTES * 2, FILE_BYTES] as const
const FILE_NAME = 'large-fixture.txt'
/** The renderer's `UPLOAD_CHUNK_BYTES` (`services/notes-service.ts`). */
const UPLOAD_PART_BYTES = 8 * 1024 * 1024

/** Sever before a single body byte: the request itself fails. */
const SEVER_BEFORE_RESPONSE = 0
/** Sever 64 KiB into the body: headers are out, bytes flow, then the socket dies. */
const SEVER_MID_BODY = 64 * 1024

// One call spends at most `1 + DEFAULT_MAX_RETRIES` attempts per chunk (`memry-core`
// `protocol/http/retry.rs`). Parallel downloads (`MAX_CONCURRENT_CHUNKS = 4`) run the remaining
// `EXPECTED_CHUNKS - 1` severed chunks concurrently in one call, so a single call can trigger at
// most `(EXPECTED_CHUNKS - 1) * IN_CALL_CHUNK_ATTEMPTS` fault hits. A severed GET beyond that
// count was sent by a second call: the queue re-drove the item off the sidecar.
const IN_CALL_CHUNK_ATTEMPTS = 4
const MAX_IN_CALL_FAULT_HITS = (EXPECTED_CHUNKS - 1) * IN_CALL_CHUNK_ATTEMPTS

/** The window key the background download's answer lands under. */
const RESULT_KEY = '__memryDownloadNoteFiles'

interface DownloadResult {
  success: boolean
  error?: string | null
  retry?: string | null
}

/** Compressible-but-not-uniform bytes, the same formula the renderer seeds with. */
function fixtureBytes(): Buffer {
  const payload = Buffer.alloc(FILE_BYTES)
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + (i >> 13)) & 0xff
  return payload
}

interface PartialState {
  size: number
  completedChunks: number[]
  bytesWritten: number
  chunkCount: number
}

interface SidecarJson {
  version?: number
  chunkCount?: number
  chunksDone?: number
  completedChunks?: number[]
  bytesWritten?: number
}

/** The `.mrypart` + sidecar pair in `dir`, or null if absent. */
function readPartial(dir: string): PartialState | null {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return null
  }
  const found = names.find((name) => name.endsWith('.mrypart'))
  if (!found) return null
  const partial = join(dir, found)
  try {
    const sidecar = JSON.parse(readFileSync(`${partial}.json`, 'utf8')) as SidecarJson
    const completedChunks = Array.isArray(sidecar.completedChunks)
      ? sidecar.completedChunks
      : typeof sidecar.chunksDone === 'number'
        ? Array.from({ length: sidecar.chunksDone }, (_, i) => i)
        : null
    if (
      completedChunks === null ||
      typeof sidecar.chunkCount !== 'number' ||
      typeof sidecar.bytesWritten !== 'number'
    ) {
      return null
    }
    return {
      size: statSync(partial).size,
      completedChunks,
      bytesWritten: sidecar.bytesWritten,
      chunkCount: sidecar.chunkCount
    }
  } catch {
    return null
  }
}

async function deviceId(page: Page): Promise<string> {
  const id = (await invoke<{ deviceId: string | null }>(page, 'account_get_info')).deviceId
  if (!id) throw new Error('the device has no id')
  return id
}

async function signIn(
  app: TauriApp,
  page: Page,
  device: SharedSyncBootstrap['deviceA']
): Promise<void> {
  await bootstrapSyncDevice(app, device)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await waitForAppReady(page)
}

interface Staged {
  noteId: string
  /** B's `attachments/<noteId>/`, where the download and its partial land. */
  dir: string
  deviceB: string
}

/**
 * Device A uploads a three-chunk attachment its note embeds; device B, with eager downloads off,
 * pulls the note and is left ready to download that attachment on demand.
 */
async function stageDevices(args: {
  app: TauriApp
  appB: TauriApp
  page: Page
  pageB: Page
  vaultPathB: string
  syncBootstrap: SharedSyncBootstrap
}): Promise<Staged> {
  const { app, appB, page, pageB, vaultPathB, syncBootstrap } = args

  // B is on-demand before it ever pulls, so the pull starts no download of its own.
  await invoke(pageB, 'settings_set_group', {
    group: 'sync',
    patch: { attachmentAutoDownload: false }
  })

  const note = await createNote(page, {
    title: `download-manager-${Date.now().toString(36)}`,
    content: 'holds one large attachment'
  })
  // The bytes are built in the renderer: 16.5 MiB would cross WebDriver as a 22 MB string. Over
  // `MAX_UPLOAD_BODY` (16 MiB), so they go in parts, as the renderer's `uploadInParts` sends them.
  const saved = await page.evaluate(
    async ([noteId, size, name, part]: [string, number, string, number]) => {
      const body = new Uint8Array(size)
      for (let i = 0; i < body.length; i++) body[i] = (i * 31 + (i >> 13)) & 0xff
      const call = window.__TAURI__.core.invoke
      const id = (await call('notes_upload_attachment_begin', {
        noteId,
        fileName: name,
        size
      })) as string
      for (let offset = 0; offset < size; offset += part) {
        const done = (await call(
          'notes_upload_attachment_chunk',
          body.subarray(offset, offset + part),
          { headers: { 'x-memry-meta': JSON.stringify({ id, offset }) } }
        )) as { path: string; size: number } | null
        if (done) return done
      }
      throw new Error('the last part answered no saved file')
    },
    [note.id, FILE_BYTES, FILE_NAME, UPLOAD_PART_BYTES] as [string, number, string, number]
  )
  expect(saved.size).toBe(FILE_BYTES)
  const expectedBody = `![large](${saved.path})`
  await invoke(page, 'notes_update', {
    input: { id: note.id, content: `${expectedBody}\n` }
  })

  // Uploads run from the attachment re-drive, which a sync start runs (`runners.rs`), so A signs
  // in with the file already in place. Electron called `syncAttachments.upload` here instead.
  await signIn(app, page, syncBootstrap.deviceA)
  // The chunk count is a floor, as Electron's was.
  await expect
    .poll(
      async () => {
        await syncNow(page)
        return {
          referenced: (await attachmentReferences(app, note.id)).length > 0,
          chunks: (await serverChunks(syncBootstrap)) >= EXPECTED_CHUNKS
        }
      },
      { timeout: 180_000, intervals: [2_000] }
    )
    .toEqual({ referenced: true, chunks: true })

  await signIn(appB, pageB, syncBootstrap.deviceB)
  // The note's body lands after its record, so wait for its attachment references and final body
  // together: the first test snapshots the note next and asserts the download leaves it unchanged.
  await expect
    .poll(
      async () => {
        await syncNow(page)
        await syncNow(pageB)
        const current = await getNote(pageB, note.id)
        return {
          referenced: (await attachmentReferences(appB, note.id)).length > 0,
          title: current?.title ?? null,
          content: current?.content.trim() ?? null
        }
      },
      { timeout: 240_000, intervals: [2_000] }
    )
    .toEqual({ referenced: true, title: note.title, content: expectedBody })

  const dir = join(vaultPathB, 'attachments', note.id)
  // Off means off: nothing downloaded it yet.
  expect(readPartial(dir)).toBeNull()
  return { noteId: note.id, dir, deviceB: await deviceId(pageB) }
}

/**
 * Lets B's first chunk GET through and severs every later one, for as long as the rule stands.
 * Returns the path of the chunk that got through, once one has.
 */
function cutAfterFirstChunk(proxy: SyncProxy, deviceB: string, afterBytes: number): () => string {
  let first: string | null = null
  proxy.injectFault({
    deviceId: deviceB,
    match: (method, pathname) => {
      if (method !== 'GET' || !pathname.startsWith(CHUNK_PATH_PREFIX)) return false
      if (first === null) {
        first = pathname
        return false
      }
      return pathname !== first
    },
    afterBytes,
    maxHits: Number.MAX_SAFE_INTEGER
  })
  return () => {
    if (first === null) throw new Error('no chunk GET got through')
    return first
  }
}

/**
 * Starts the open's download in B's renderer and returns at once: the call resolves only once the
 * file lands, past the driver's script timeout. Its answer lands on `window[RESULT_KEY]`.
 */
async function startDownload(page: Page, noteId: string): Promise<void> {
  await page.evaluate(
    ([id, key]: [string, string]) => {
      const slot = window as unknown as Record<string, unknown>
      delete slot[key]
      void window.__TAURI__.core.invoke('sync_download_note_files', { input: { noteId: id } }).then(
        (result) => {
          slot[key] = result
        },
        (error: unknown) => {
          slot[key] = { success: false, error: String(error) }
        }
      )
    },
    [noteId, RESULT_KEY] as [string, string]
  )
}

const downloadResult = (page: Page): Promise<DownloadResult | null> =>
  page.evaluate(
    (key: string) => ((window as unknown as Record<string, unknown>)[key] ?? null) as never,
    RESULT_KEY
  )

/** B's chunk GETs since `from`, counted per path. */
function chunkGets(proxy: SyncProxy, deviceB: string, from: number): Map<string, number> {
  const counts = new Map<string, number>()
  for (const record of proxy.records.slice(from)) {
    if (record.deviceId !== deviceB || record.method !== 'GET') continue
    if (!record.path.startsWith(CHUNK_PATH_PREFIX)) continue
    counts.set(record.path, (counts.get(record.path) ?? 0) + 1)
  }
  return counts
}

/**
 * Expected `.mrypart` + sidecar state once one verified chunk (`ordinal`) has landed at its
 * fixed offset while the other two chunks were severed before decryption.
 */
function expectedSingleChunkPartial(ordinal: number): PartialState {
  return {
    chunkCount: EXPECTED_CHUNKS,
    completedChunks: [ordinal],
    bytesWritten: CHUNK_SIZES[ordinal],
    size: CHUNK_ENDS[ordinal]
  }
}

/** Waits for the first verified chunk on disk; fails with the download's answer if it settled. */
async function waitForPrefix(page: Page, dir: string): Promise<PartialState> {
  const seen = await pollUntil(
    async () => {
      if ((readPartial(dir)?.completedChunks.length ?? 0) >= 1) return 'partial'
      return (await downloadResult(page)) ? 'settled' : undefined
    },
    { timeoutMs: 120_000, intervalMs: 250 }
  )
  if (seen === 'settled') {
    throw new Error(
      `download settled before any chunk reached disk: ${JSON.stringify(await downloadResult(page))}`
    )
  }
  expect(seen, 'no verified chunk ever appeared next to the destination').toBe('partial')
  const partial = readPartial(dir)
  if (partial === null) {
    throw new Error('partial disappeared immediately after appearing')
  }
  expect(partial.completedChunks).toHaveLength(1)
  const ordinal = partial.completedChunks[0]
  expect(ordinal).toBeGreaterThanOrEqual(0)
  expect(ordinal).toBeLessThan(EXPECTED_CHUNKS)
  const expected = expectedSingleChunkPartial(ordinal)
  expect(partial).toEqual(expected)
  return expected
}

/** Lifts the cut, waits for the download, and checks the landed bytes and the chunk GETs. */
async function finishAndCheck(args: {
  page: Page
  proxy: SyncProxy
  staged: Staged
  from: number
  firstChunk: string
}): Promise<void> {
  const { page, proxy, staged, from, firstChunk } = args
  proxy.clearFaults()
  await expect
    .poll(() => downloadResult(page), { timeout: 180_000, intervals: [1_000] })
    .not.toBeNull()
  const result = await downloadResult(page)
  expect(result?.success, result?.error ?? 'resumed transfer failed').toBe(true)

  const names = readdirSync(staged.dir)
  expect(
    names.filter((name) => name.endsWith('.mrypart') || name.endsWith('.mrypart.json')),
    'the partial must be renamed into place'
  ).toEqual([])
  expect(names).toHaveLength(1)
  const landed = readFileSync(join(staged.dir, names[0]))
  expect(landed.length).toBe(FILE_BYTES)
  expect(createHash('sha256').update(landed).digest('hex')).toBe(
    createHash('sha256').update(fixtureBytes()).digest('hex')
  )

  // RESUMES, NEVER RESTARTS: the chunk that landed before the cut is never asked for again.
  const gets = chunkGets(proxy, staged.deviceB, from)
  expect(
    gets.get(firstChunk),
    'the chunk that landed before the cut was re-downloaded: the transfer restarted'
  ).toBe(1)
  expect(gets.size).toBe(EXPECTED_CHUNKS)
}

const readNoteState = (page: Page, id: string) =>
  invoke<{ content: string; modified: number; wordCount: number } | null>(page, 'notes_get', {
    id
  }).then((note) =>
    note ? { content: note.content, modified: note.modified, wordCount: note.wordCount } : null
  )

test.describe('Attachment download manager', () => {
  test('resumes an interrupted transfer from disk instead of restarting it', async ({
    app,
    appB,
    page,
    pageB,
    vaultPathB,
    syncBootstrap,
    syncProxy
  }) => {
    test.setTimeout(600_000)
    const staged = await stageDevices({ app, appB, page, pageB, vaultPathB, syncBootstrap })
    const noteBefore = await readNoteState(pageB, staged.noteId)
    expect(noteBefore, 'the note record never reached device B').not.toBeNull()

    const from = syncProxy.records.length
    const firstChunk = cutAfterFirstChunk(syncProxy, staged.deviceB, SEVER_BEFORE_RESPONSE)
    await startDownload(pageB, staged.noteId)

    // STREAMS TO DISK.
    const partialBeforeCut = await waitForPrefix(pageB, staged.dir)
    // The first chunk can land before the next GET goes out, so the cut is waited for.
    expect(
      await pollUntil(() => syncProxy.faultHits() > 0, { timeoutMs: 60_000, intervalMs: 100 }),
      'the fault never fired: nothing was interrupted'
    ).toBe(true)
    expect(chunkGets(syncProxy, staged.deviceB, from).get(firstChunk())).toBe(1)

    // SURVIVES AN ABANDONED TRANSFER: more severed GETs than one call may send means the first
    // call failed and the queue re-drove it; the verified chunk must still be on disk.
    const severedBeyondOneCall = await pollUntil(
      () => syncProxy.faultHits() > MAX_IN_CALL_FAULT_HITS,
      { timeoutMs: 240_000, intervalMs: 250 }
    )
    expect(
      severedBeyondOneCall,
      'the transfer was never abandoned and re-driven, so nothing resumed off the sidecar'
    ).toBe(true)
    expect(
      readPartial(staged.dir),
      'the abandoned transfer discarded its verified chunk instead of keeping it for the re-drive'
    ).toEqual(partialBeforeCut)
    expect(chunkGets(syncProxy, staged.deviceB, from).get(firstChunk())).toBe(1)
    expect(await downloadResult(pageB), 'the open gave up on a transient cut').toBeNull()

    await finishAndCheck({ page: pageB, proxy: syncProxy, staged, from, firstChunk: firstChunk() })

    // DOES NOT RE-APPLY THE NOTE.
    expect(await readNoteState(pageB, staged.noteId)).toEqual(noteBefore)
  })

  test('keeps the verified prefix when the socket is cut mid-body', async ({
    app,
    appB,
    page,
    pageB,
    vaultPathB,
    syncBootstrap,
    syncProxy
  }) => {
    test.setTimeout(600_000)
    const staged = await stageDevices({ app, appB, page, pageB, vaultPathB, syncBootstrap })

    const from = syncProxy.records.length
    const firstChunk = cutAfterFirstChunk(syncProxy, staged.deviceB, SEVER_MID_BODY)
    await startDownload(pageB, staged.noteId)
    const partialBeforeCut = await waitForPrefix(pageB, staged.dir)

    // A mid-body cut is still only the transport failing: the call that hit it fails, the queue
    // re-drives, and the verified chunk on disk survives both.
    const severedBeyondOneCall = await pollUntil(
      () => syncProxy.faultHits() > MAX_IN_CALL_FAULT_HITS,
      { timeoutMs: 240_000, intervalMs: 250 }
    )
    expect(severedBeyondOneCall, 'a mid-body cut was not re-driven').toBe(true)
    expect(readPartial(staged.dir), 'the mid-body cut discarded the verified chunk').toEqual(
      partialBeforeCut
    )
    expect(chunkGets(syncProxy, staged.deviceB, from).get(firstChunk())).toBe(1)
    expect(await downloadResult(pageB), 'the open gave up on a mid-body cut').toBeNull()

    await finishAndCheck({ page: pageB, proxy: syncProxy, staged, from, firstChunk: firstChunk() })
  })
})
