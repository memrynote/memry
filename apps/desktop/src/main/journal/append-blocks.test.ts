/**
 * "Move to journal day" through real adapters: a vault on disk, real data and
 * index databases, the CRDT provider and the write-back. The target half is the
 * `notes:append-blocks-to-journal` handler; the source half is what the
 * renderer's `removeBlocks` does to the source day's doc, then its write-back.
 * The moved block (nested children, a canceled item, a `{check}` checkbox and a
 * task line) must end up on the target day exactly once and leave the source.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as Y from 'yjs'
import { JournalChannels, NotesChannels } from '@memry/contracts/ipc-channels'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import { invokeHandler, mockIpcMain, resetIpcMocks } from '@tests/utils/mock-ipc'
import { createTestVault, type TestVaultResult } from '@tests/utils/test-vault'
import {
  asClientDb,
  createTestDataDb,
  createTestIndexDb,
  type TestDatabaseResult
} from '@tests/utils/test-db'
import type { VaultStatus, VaultConfig } from '@memry/contracts/vault-api'
import * as vaultIndex from '../vault/status'
import * as database from '../database'
import * as databaseClient from '../database/client'
import { registerJournalHandlers } from '../ipc/journal-handlers'
import { registerNotesHandlers } from '../ipc/notes-handlers'
import { startProjectionRuntime, stopProjectionRuntime } from '../projections'
import { createNoteDerivedStateProjector } from '../projections/projectors/note-derived-state-projector'
import { getCrdtProvider, resetCrdtProvider } from '../sync/crdt-provider'
import { resetWritebackState, writebackNow } from '../sync/crdt-writeback'
import { markdownToYFragment, yDocToMarkdown } from '../sync/blocknote-converter'
import { resolveJournalEntryId } from './create-entry'

vi.mock('electron', () => {
  const mockWindow = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  return {
    app: { getPath: () => '/tmp', getVersion: () => '0.0.0' },
    ipcMain: mockIpcMain,
    BrowserWindow: { getAllWindows: vi.fn(() => [mockWindow]), fromId: () => null },
    shell: { openPath: vi.fn(() => Promise.resolve('')), showItemInFolder: vi.fn() }
  }
})
vi.mock('../sync/local-mutations', () => ({
  enqueueLocalSyncCreate: vi.fn(),
  enqueueLocalSyncDelete: vi.fn(),
  enqueueLocalSyncUpdate: vi.fn()
}))

const SOURCE_DATE = '2026-06-01'
const TARGET_DATE = '2026-06-02'

const MOVED_LINES = [
  '- [ ] Pack bags {canceled}',
  '  - [ ] Passport {check}',
  '  - [ ] Book taxi {task:task-1}'
]
const SOURCE_BODY = ['Morning.', '', ...MOVED_LINES, '', 'Evening.'].join('\n')

let vault: TestVaultResult
let dataDb: TestDatabaseResult
let indexDb: TestDatabaseResult

beforeEach(() => {
  vault = createTestVault('journal-append-blocks')
  dataDb = createTestDataDb()
  indexDb = createTestIndexDb()
  vi.spyOn(vaultIndex, 'getStatus').mockReturnValue({
    isOpen: true,
    path: vault.path,
    isIndexing: false,
    indexProgress: 100,
    error: null
  } satisfies VaultStatus)
  vi.spyOn(vaultIndex, 'getConfig').mockReturnValue({
    excludePatterns: ['.git', 'node_modules', '.trash'],
    defaultNoteFolder: 'notes',
    journalFolder: 'journal',
    journalDateFormat: 'YYYY-MM-DD',
    attachmentsFolder: 'attachments'
  } satisfies VaultConfig)
  vi.spyOn(database, 'getDatabase').mockReturnValue(asClientDb(dataDb.db))
  vi.spyOn(database, 'getIndexDatabase').mockReturnValue(indexDb.db)
  vi.spyOn(databaseClient, 'getDatabase').mockReturnValue(asClientDb(dataDb.db))
  vi.spyOn(databaseClient, 'getIndexDatabase').mockReturnValue(indexDb.db)
  vi.spyOn(database, 'updateFtsContent').mockImplementation(() => {})
  registerJournalHandlers()
  registerNotesHandlers()
  startProjectionRuntime([createNoteDerivedStateProjector(() => vault.path)])
})

afterEach(async () => {
  await stopProjectionRuntime({ drain: true })
  resetWritebackState()
  resetCrdtProvider()
  resetIpcMocks()
  vi.restoreAllMocks()
  indexDb.close()
  dataDb.close()
  vault.cleanup()
})

const dayFile = (date: string): string => path.join(vault.path, 'journal', `${date}.md`)

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

/** The source day as an open editor holds it: created, its doc seeded with the body. */
async function openSourceDay(): Promise<{ id: string; doc: Y.Doc }> {
  await invokeHandler(JournalChannels.invoke.CREATE_ENTRY, {
    date: SOURCE_DATE,
    content: SOURCE_BODY
  })
  const id = resolveJournalEntryId(SOURCE_DATE)
  const doc = getCrdtProvider().getDoc(id) as Y.Doc
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  if (fragment.length === 0) await markdownToYFragment(SOURCE_BODY, fragment)
  return { id, doc }
}

/** What the editor's `removeBlocks` writes into the doc: the top-level block, children included. */
function removeTopLevelBlock(doc: Y.Doc, text: string): void {
  const group = doc.getXmlFragment(CRDT_FRAGMENT_NAME).get(0) as Y.XmlElement
  const index = group.toArray().findIndex((child) => {
    if (!(child instanceof Y.XmlElement)) return false
    const content = child.get(0)
    return content instanceof Y.XmlElement && content.toJSON().includes(text)
  })
  expect(index).toBeGreaterThanOrEqual(0)
  group.delete(index, 1)
}

async function moveBlock(
  sourceId: string,
  date: string,
  seed?: { content: string; tags?: string[] }
): Promise<{ entryId: string }> {
  return invokeHandler(NotesChannels.invoke.APPEND_BLOCKS_TO_JOURNAL, {
    sourceNoteId: sourceId,
    date,
    markdown: MOVED_LINES.join('\n'),
    ...(seed ? { seed } : {})
  })
}

const TEMPLATE = { content: '## Plan\n\n## Notes', tags: ['daily'] }

describe('Move to journal day', () => {
  it('leaves the block, its children and its task line on the target day exactly once', async () => {
    await invokeHandler(JournalChannels.invoke.CREATE_ENTRY, {
      date: TARGET_DATE,
      content: 'Plan.'
    })
    const source = await openSourceDay()

    const result = await moveBlock(source.id, TARGET_DATE)
    expect(result).toMatchObject({ success: true, entryId: resolveJournalEntryId(TARGET_DATE) })
    removeTopLevelBlock(source.doc, 'Pack bags')
    await writebackNow(source.id, source.doc)

    const target = fs.readFileSync(dayFile(TARGET_DATE), 'utf8')
    const sourceFile = fs.readFileSync(dayFile(SOURCE_DATE), 'utf8')
    // Appended after what the day held, nesting and markers intact.
    expect(target).toContain(`Plan.\n\n${MOVED_LINES.join('\n')}`)
    for (const line of ['Pack bags {canceled}', 'Passport {check}', 'Book taxi {task:task-1}']) {
      expect.soft(count(target, line)).toBe(1)
      expect.soft(count(sourceFile, line)).toBe(0)
    }
    expect(sourceFile).toContain('Morning.')
    expect(sourceFile).toContain('Evening.')

    // The target day's doc holds the block too, so an open editor shows it
    // and its next write-back keeps it.
    const targetDoc = getCrdtProvider().getDoc(resolveJournalEntryId(TARGET_DATE)) as Y.Doc
    const targetDocText = (await yDocToMarkdown(targetDoc)) ?? ''
    expect(count(targetDocText, 'Pack bags')).toBe(1)
    expect(count(targetDocText, '{task:task-1}')).toBe(1)
  })

  it('creates the target day when it has no entry', async () => {
    const source = await openSourceDay()
    expect(fs.existsSync(dayFile(TARGET_DATE))).toBe(false)

    await moveBlock(source.id, TARGET_DATE)

    const target = fs.readFileSync(dayFile(TARGET_DATE), 'utf8')
    expect(target).toContain(MOVED_LINES.join('\n'))
    expect(count(target, 'Pack bags')).toBe(1)
  })

  it('writes the template above the block on a day with no entry', async () => {
    const source = await openSourceDay()

    await moveBlock(source.id, TARGET_DATE, TEMPLATE)

    const target = fs.readFileSync(dayFile(TARGET_DATE), 'utf8')
    expect(target).toContain(`## Plan\n\n## Notes\n\n${MOVED_LINES.join('\n')}`)
    expect(target).toMatch(/tags:\s*\n\s*- daily/)
  })

  it('keeps what a day holds when it was written after the renderer saw it empty', async () => {
    const source = await openSourceDay()
    // The renderer resolved the template for an empty day; this write landed
    // before the append reached main.
    await invokeHandler(JournalChannels.invoke.CREATE_ENTRY, {
      date: TARGET_DATE,
      content: 'Synced from the phone.'
    })

    await moveBlock(source.id, TARGET_DATE, TEMPLATE)

    const target = fs.readFileSync(dayFile(TARGET_DATE), 'utf8')
    expect(target).toContain(`Synced from the phone.\n\n${MOVED_LINES.join('\n')}`)
    expect(target).not.toContain('## Plan')
  })

  it('refuses a move onto the day the block already lives on, writing nothing', async () => {
    const source = await openSourceDay()
    const before = fs.readFileSync(dayFile(SOURCE_DATE), 'utf8')

    const result = await moveBlock(source.id, SOURCE_DATE)

    expect(result).toMatchObject({ success: false })
    expect(fs.readFileSync(dayFile(SOURCE_DATE), 'utf8')).toBe(before)
  })
})
