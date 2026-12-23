import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LeveldbPersistence } from 'y-leveldb'
import * as Y from 'yjs'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import {
  CRITIC_MARKUP_MARKS_ARRAY,
  bindSuggestionUndo,
  readCriticMarkupMarksFromYDoc,
  updateCriticMarkupMarksInYDoc
} from '@memry/shared'
import { createTestDataDb, createTestIndexDb, type TestDatabaseResult } from '@tests/utils/test-db'
import { insertNoteCache } from '@main/database/queries/notes'
import { generateContentHash } from '../vault/frontmatter'
import {
  markdownToYFragment,
  yDocToMarkdown,
  yDocToMarkdownWithWritingRanges
} from './blocknote-converter'
import { compactYDoc } from '@memry/sync-client/crdt-compact-utils'
import { takeOwedFile } from './crdt-external-feed'
import { replaceDocBody } from './crdt-feed'
import { owesFileBody, recordOwedFileBody } from './crdt-owed-file-body'
import { serializeNoteBody } from './writing-markdown'
import { getCrdtProvider, resetCrdtProvider } from './crdt-provider'
import { resetWritebackState, writebackNow } from './crdt-writeback'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))
vi.mock('../telemetry/diagnostics', () => ({ trackMainLog: vi.fn(), trackMainError: vi.fn() }))
vi.mock('../database/client', () => ({
  getIndexDatabase: () => index.db,
  getDatabase: () => data.db,
  isDatabaseInitialized: () => true
}))
vi.mock('../store', () => ({ recordCrdtPersistenceOutcome: () => 0 }))
vi.mock('./crdt-store-path', () => ({
  prepareVaultCrdtStore: async () => ({ storagePath: path.join(root, 'store'), vaultUuid: 'test' })
}))
vi.mock('./crdt-store-epoch', () => ({ reconcileCrdtStoreEpoch: vi.fn() }))
vi.mock('./crdt-persistence', () => ({
  openCrdtPersistence: async (dir: string) => new LeveldbPersistence(dir)
}))
vi.mock('../vault/notes-io', () => ({
  getVaultRoot: () => root,
  toAbsolutePath: (relative: string) => path.join(root, relative)
}))
vi.mock('../vault/notes-versions', () => ({
  createSnapshot: vi.fn(),
  maybeCreateSignificantSnapshot: vi.fn()
}))
vi.mock('../vault/note-sync', () => ({
  syncNoteToCache: vi.fn(),
  refusesCaseTwinFile: () => false
}))
vi.mock('../vault/attachment-rename-reconcile', () => ({ reconcileRenamedAttachments: vi.fn() }))
vi.mock('../projections', () => ({ flushProjectionEvents: vi.fn() }))
vi.mock('../notes/note-date-reminders', () => ({ syncNoteDateReminders: vi.fn() }))
vi.mock('@memry/app-core/reminders', () => ({ createRemindersService: vi.fn() }))
vi.mock('./local-mutations', () => ({
  enqueueLocalSyncCreate: vi.fn(),
  enqueueLocalSyncDelete: vi.fn(),
  enqueueLocalSyncUpdate: vi.fn()
}))

const NOTE = 'plan'
const FILE = 'Plan.md'
const SEED = '{~~Old~>Alpha~~} and {~~prior~>beta~~}.\n'
let root: string
let index: TestDatabaseResult
let data: TestDatabaseResult

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-writeback-'))
  index = createTestIndexDb()
  data = createTestDataDb()
})

function seedFile(body: string): void {
  fs.writeFileSync(path.join(root, FILE), body)
  insertNoteCache(index.db, {
    id: NOTE,
    path: FILE,
    title: 'Plan',
    createdAt: '2026-01-01T00:00:00.000Z',
    modifiedAt: '2026-01-01T00:00:00.000Z',
    contentHash: generateContentHash(body)
  })
}

async function closeProvider(): Promise<void> {
  await getCrdtProvider().destroy()
  resetCrdtProvider()
  resetWritebackState()
}

afterEach(async () => {
  await closeProvider()
  index.close()
  data.close()
  fs.rmSync(root, { recursive: true, force: true })
})

async function openDoc(): Promise<Y.Doc> {
  const provider = getCrdtProvider()
  await provider.initPersistence(root)
  expect(provider.hasPersistence()).toBe(true)
  return provider.open(NOTE, undefined, { skipSeed: true })
}

async function writeFileNow(doc: Y.Doc): Promise<string> {
  await writebackNow(NOTE, doc)
  await getCrdtProvider().whenPersisted(NOTE)
  return fs.readFileSync(path.join(root, FILE), 'utf8')
}

// Reopen the provider and its LevelDB store for each remote pass.
async function project(...updates: Uint8Array[]): Promise<string> {
  const doc = await openDoc()
  for (const update of updates) getCrdtProvider().applyRemoteUpdate(NOTE, update)
  const changed = vi.fn()
  doc.on('update', changed)
  const file = await writeFileNow(doc)
  await closeProvider()
  expect(changed).not.toHaveBeenCalled()
  return file
}

function paragraph(doc: Y.Doc): Y.XmlText {
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  const text = [...fragment.createTreeWalker(() => true)].find((node) => node instanceof Y.XmlText)
  if (!text) throw new Error('missing paragraph')
  return text
}

it.each([
  { first: 'prefix', split: false },
  { first: 'resolution', split: false },
  { first: 'prefix', split: true },
  { first: 'resolution', split: true }
])(
  'keeps the unresolved substitution after reopen: $first first, split writes: $split (#3531)',
  async ({ first, split }) => {
    seedFile(SEED)
    const peer = new Y.Doc()
    const fragment = peer.getXmlFragment(CRDT_FRAGMENT_NAME)
    expect(await markdownToYFragment(SEED, fragment, FILE)).toBe(true)
    const seed = Y.encodeStateAsUpdate(peer)
    const before = Y.encodeStateVector(peer)
    const [alpha, beta] = readCriticMarkupMarksFromYDoc(peer)
    const resolver = new Y.Doc()
    Y.applyUpdate(resolver, seed)
    updateCriticMarkupMarksInYDoc(resolver, { remove: [beta.id] })
    const resolve = Y.encodeStateAsUpdate(resolver, before)
    const text = paragraph(peer)
    text.insert(0, 'Hi ')
    const prefix = Y.encodeStateAsUpdate(peer, before)
    Y.applyUpdate(peer, resolve)

    const [one, two] = first === 'prefix' ? [prefix, resolve] : [resolve, prefix]
    const files = split
      ? [await project(seed, one), await project(two)]
      : [await project(seed, one, two)]
    const intermediate = first === 'prefix' ? 'Hi ' + SEED : '{~~Old~>Alpha~~} and beta.\n'
    const resolved = 'Hi {~~Old~>Alpha~~} and beta.\n'
    expect(files).toEqual(split ? [intermediate, resolved] : [resolved])

    const merged = Y.encodeStateVector(peer)
    updateCriticMarkupMarksInYDoc(peer, {
      upsert: [{ id: 'add', kind: 'addition', start: 9, end: 12, visibleText: 'and' }]
    })
    expect(await project(Y.encodeStateAsUpdate(peer, merged))).toBe(
      'Hi {~~Old~>Alpha~~} {++and++} beta.\n'
    )

    const added = Y.encodeStateVector(peer)
    text.insert(0, 'Again: ')
    updateCriticMarkupMarksInYDoc(peer, {
      upsert: [
        { id: 'c1', kind: 'comment', start: 20, end: 24, visibleText: 'beta', body: 'Check' }
      ]
    })
    expect(await project(Y.encodeStateAsUpdate(peer, added))).toBe(
      'Again: Hi {~~Old~>Alpha~~} {++and++} {==beta==}{>>id=c1;type=comment | Check<<}.\n'
    )

    const commented = Y.encodeStateVector(peer)
    updateCriticMarkupMarksInYDoc(peer, { remove: [alpha.id, 'c1'] })
    expect(await project(Y.encodeStateAsUpdate(peer, commented))).toBe(
      'Again: Hi Alpha {++and++} beta.\n'
    )

    const reopened = await openDoc()
    expect(reopened.getArray(CRITIC_MARKUP_MARKS_ARRAY).toArray()).toEqual([
      expect.objectContaining({ id: 'add', start: 9, end: 12 })
    ])
  }
)

it.each([
  {
    edit: 'delete the marked copy',
    tail: ' first. Alpha second.',
    before: '',
    remove: 'Alpha first. ',
    expected: 'Alpha second.'
  },
  {
    edit: 'edit the unmarked copy',
    tail: ' first. Alpha second.',
    before: 'Alpha first. Alph',
    remove: 'a',
    expected: '{~~Old~>Alpha~~} first. Alph second.'
  },
  {
    edit: 'delete the unmarked copy',
    tail: ' first. Alpha second.',
    before: 'Alpha first. ',
    remove: 'Alpha ',
    expected: '{~~Old~>Alpha~~} first. second.'
  },
  {
    edit: 'delete the marked copy with identical neighbors',
    tail: ' Alpha.',
    before: '',
    remove: 'Alpha ',
    expected: 'Alpha.'
  },
  {
    edit: 'delete the unmarked copy with identical neighbors',
    tail: ' Alpha.',
    before: 'Alpha',
    remove: ' Alpha',
    expected: '{~~Old~>Alpha~~}.'
  },
  {
    edit: 'delete one of two indistinguishable legacy copies',
    legacy: true,
    tail: ' Alpha.',
    before: 'Alpha',
    remove: ' Alpha',
    expected: 'Alpha.'
  }
])(
  'only carries a surviving suggestion across reopen: $edit',
  async ({ tail, before, remove, expected, legacy }) => {
    const body = '{~~Old~>Alpha~~}' + tail + '\n'
    seedFile(body)
    const peer = new Y.Doc()
    expect(await markdownToYFragment(body, peer.getXmlFragment(CRDT_FRAGMENT_NAME), FILE)).toBe(
      true
    )
    if (legacy) {
      const marks = peer.getArray(CRITIC_MARKUP_MARKS_ARRAY)
      const [mark] = readCriticMarkupMarksFromYDoc(peer)
      marks.delete(0, 1)
      marks.push([
        {
          id: mark.id,
          kind: mark.kind,
          visibleText: mark.visibleText,
          originalText: mark.originalText,
          start: mark.start,
          end: mark.end
        }
      ])
    }
    const text = paragraph(peer)
    text.insert(0, 'Hi ')
    expect(await project(Y.encodeStateAsUpdate(peer))).toBe('Hi ' + body)

    const prefixed = Y.encodeStateVector(peer)
    const start = 'Hi '.length + before.length
    expect(text.toString().slice(start, start + remove.length)).toBe(remove)
    text.delete(start, remove.length)
    expect.soft(await project(Y.encodeStateAsUpdate(peer, prefixed))).toBe('Hi ' + expected + '\n')

    const deleted = Y.encodeStateVector(peer)
    text.insert(0, 'Again: ')
    expect(await project(Y.encodeStateAsUpdate(peer, deleted))).toBe('Again: Hi ' + expected + '\n')
  }
)

async function openAfterRemotePrefix(): Promise<Y.Doc> {
  const body = '{~~Old~>Alpha~~}.\n'
  seedFile(body)
  const peer = new Y.Doc()
  expect(await markdownToYFragment(body, peer.getXmlFragment(CRDT_FRAGMENT_NAME), FILE)).toBe(true)
  paragraph(peer).insert(0, 'Hi ')
  expect(await project(Y.encodeStateAsUpdate(peer))).toBe('Hi {~~Old~>Alpha~~}.\n')
  const doc = await openDoc()
  expect(doc.getArray(CRITIC_MARKUP_MARKS_ARRAY).toArray()).toEqual([
    expect.objectContaining({ originalText: 'Old', visibleText: 'Alpha', start: 0, end: 5 })
  ])
  return doc
}

const DUPLICATE = '{~~Old~>Alpha~~} first. Alpha second.\n'

async function seedDuplicate() {
  seedFile(DUPLICATE)
  const doc = await openDoc()
  expect(await markdownToYFragment(DUPLICATE, doc.getXmlFragment(CRDT_FRAGMENT_NAME), FILE)).toBe(
    true
  )
  return doc
}

it('rebinds an explicit file suggestion only when replacement changes the text owner', async () => {
  const doc = await seedDuplicate()
  const marks = doc.getArray(CRITIC_MARKUP_MARKS_ARRAY)
  const original = marks.get(0)
  expect(await replaceDocBody(doc, NOTE, DUPLICATE)).toBe(true)
  expect(marks.get(0)).toBe(original)
  const edited = DUPLICATE.replace('second', 'changed')
  expect(await replaceDocBody(doc, NOTE, edited)).toBe(true)
  expect(marks.get(0)).toBe(original)
  const item = Y.createRelativePositionFromTypeIndex(marks, 0).item!
  expect(doc.getMap('criticMarkupUndoAnchors').has(`${item.client}:${item.clock}`)).toBe(true)
  await getCrdtProvider().whenPersisted(NOTE)
  await closeProvider()
  expect(await project()).toBe(edited)
})

it.each(['# Heading', '- List item'])(
  'keeps the explicit occurrence across two replacements and reopens with %s',
  async (block) => {
    const doc = await seedDuplicate()
    const slot = (owner: Y.Doc) =>
      Y.createRelativePositionFromTypeIndex(owner.getArray(CRITIC_MARKUP_MARKS_ARRAY), 0).item
    const original = slot(doc)
    const intermediate = DUPLICATE.replace('second', 'changed') + `\n${block}\n`
    expect(await replaceDocBody(doc, NOTE, intermediate)).toBe(true)
    await getCrdtProvider().whenPersisted(NOTE)
    await closeProvider()
    const reopened = await openDoc()
    expect(slot(reopened)).toEqual(original)
    if (block === '- List item') {
      const fragment = reopened.getXmlFragment(CRDT_FRAGMENT_NAME)
      const stop = bindSuggestionUndo(Y, fragment)
      const undo = new Y.UndoManager(fragment)
      paragraph(reopened).delete(0, 5)
      undo.undo()
      stop()
      undo.destroy()
    }
    expect.soft(await writeFileNow(reopened)).toBe(intermediate)
    const final = DUPLICATE.replace('second', 'final')
    expect(await replaceDocBody(reopened, NOTE, final)).toBe(true)
    await getCrdtProvider().whenPersisted(NOTE)
    await closeProvider()
    const restored = await openDoc()
    expect(slot(restored)).toEqual(original)
    expect(await writeFileNow(restored)).toBe(final)
  }
)

it('leaves the original generation intact if the replacement cannot prove its target', async () => {
  const doc = await seedDuplicate()
  const before = Y.encodeStateAsUpdate(doc)
  const ambiguous = DUPLICATE.replace('second', 'changed') + '\n* List item\n'
  expect(await replaceDocBody(doc, NOTE, ambiguous)).toBe(false)
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  expect(await writeFileNow(doc)).toBe(DUPLICATE)
})

it.each([
  { first: 'resolution', extra: '' },
  { first: 'replacement', extra: '' },
  { first: 'resolution', extra: '\n# Heading\n' },
  { first: 'replacement', extra: '\n# Heading\n' }
])(
  'does not resurrect a suggestion after an external edit and reopen: $first first, suffix $extra',
  async ({ first, extra }) => {
    seedFile(DUPLICATE)
    const source = new Y.Doc()
    expect(
      await markdownToYFragment(DUPLICATE, source.getXmlFragment(CRDT_FRAGMENT_NAME), FILE)
    ).toBe(true)
    const seed = Y.encodeStateAsUpdate(source)
    const before = Y.encodeStateVector(source)
    const [mark] = readCriticMarkupMarksFromYDoc(source)
    const resolution = edit(source, (peer) =>
      updateCriticMarkupMarksInYDoc(peer, { remove: [mark.id] })
    )
    const edited = DUPLICATE.replace('second', 'changed') + extra
    expect(await replaceDocBody(source, NOTE, edited)).toBe(true)
    const replacement = Y.encodeStateAsUpdate(source, before)
    const [one, two] =
      first === 'resolution' ? [resolution, replacement] : [replacement, resolution]
    expect(await project(seed, one)).toBe(
      first === 'resolution' ? 'Alpha first. Alpha second.\n' : edited
    )
    const expected = 'Alpha first. Alpha changed.\n' + extra
    expect.soft(await project(two)).toBe(expected)
    expect.soft(await project()).toBe(expected)
    expect(readCriticMarkupMarksFromYDoc(await openDoc())).toEqual([])
  }
)

it('does not transfer a replacement remap to a legacy writer reusing the suggestion id', async () => {
  const doc = await seedDuplicate()
  const marks = doc.getArray(CRITIC_MARKUP_MARKS_ARRAY)
  const [mark] = readCriticMarkupMarksFromYDoc(doc)
  const legacy = edit(doc, (peer) => {
    const array = peer.getArray(CRITIC_MARKUP_MARKS_ARRAY)
    array.delete(0, 1)
    array.push([
      { id: mark.id, kind: mark.kind, originalText: 'Old', visibleText: 'Alpha', start: 0, end: 5 }
    ])
  })
  expect(await replaceDocBody(doc, NOTE, DUPLICATE.replace('second', 'changed'))).toBe(true)
  getCrdtProvider().applyRemoteUpdate(NOTE, legacy)
  expect(marks.length).toBe(1)
  await getCrdtProvider().whenPersisted(NOTE)
  await closeProvider()
  const reopened = await openDoc()
  const [live] = readCriticMarkupMarksFromYDoc(reopened, Y)
  expect(live).not.toHaveProperty('anchorStart')
  expect(live).toMatchObject({ id: mark.id, visibleText: 'Alpha' })
})

it('does not resurrect a suggestion resolved while the replacement is being parsed', async () => {
  const doc = await seedDuplicate()
  const [mark] = readCriticMarkupMarksFromYDoc(doc)
  const replacing = replaceDocBody(doc, NOTE, DUPLICATE.replace('second', 'changed'))
  updateCriticMarkupMarksInYDoc(doc, { remove: [mark.id] })
  expect(await replacing).toBe(true)
  await getCrdtProvider().whenPersisted(NOTE)
  await closeProvider()
  expect(await project()).toBe('Alpha first. Alpha changed.\n')
  expect(readCriticMarkupMarksFromYDoc(await openDoc())).toEqual([])
})

it('replaces a different suggestion as new even when both cover the same text', async () => {
  const doc = await seedDuplicate()
  const next = DUPLICATE.replace('Old', 'Other').replace('second', 'changed')
  expect(await replaceDocBody(doc, NOTE, next)).toBe(true)
  expect(doc.getMap('criticMarkupUndoAnchors').size).toBe(0)
  expect(await writeFileNow(doc)).toBe(next)
})

it('does not remap an absent generation on a fresh Markdown addition', async () => {
  const doc = await seedDuplicate()
  const [mark] = readCriticMarkupMarksFromYDoc(doc)
  updateCriticMarkupMarksInYDoc(doc, { remove: [mark.id] })
  expect(await replaceDocBody(doc, NOTE, 'Alpha first. Alpha changed.\n')).toBe(true)
  expect(readCriticMarkupMarksFromYDoc(doc)).toEqual([])
  const newBody = 'Alpha first. {++Alpha++} changed.\n'
  expect(await replaceDocBody(doc, NOTE, newBody)).toBe(true)
  expect(doc.getMap('criticMarkupUndoAnchors').size).toBe(0)
  expect(await writeFileNow(doc)).toBe(newBody)
})

it('keeps the owed file pending when Markdown cannot preserve a live suggestion', async () => {
  const doc = await seedDuplicate()
  paragraph(doc).delete(0, 'Alpha first. '.length)
  recordOwedFileBody(NOTE)
  expect(owesFileBody(NOTE)).toBe(true)
  const before = Y.encodeStateAsUpdate(doc)
  expect(await takeOwedFile(NOTE, doc, { path: FILE, title: 'Plan', raw: 'Alpha second.\n' })).toBe(
    false
  )
  expect(owesFileBody(NOTE)).toBe(true)
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
})

it('rejects a bare legacy offset at a deletion gap even without a prior file', async () => {
  const doc = await seedDuplicate()
  const marks = doc.getArray(CRITIC_MARKUP_MARKS_ARRAY)
  const [mark] = readCriticMarkupMarksFromYDoc(doc)
  marks.delete(0, 1)
  marks.push([
    { id: mark.id, kind: mark.kind, originalText: 'Old', visibleText: 'Alpha', start: 0, end: 5 }
  ])
  paragraph(doc).delete(0, 'Alpha first. '.length)
  const result = await serializeNoteBody(
    doc,
    {},
    { yDocToMarkdown, yDocToMarkdownWithWritingRanges }
  )
  expect(result?.markdown.trim()).toBe('Alpha second.')
  expect(result?.criticMarks.unplaced).toEqual([mark.id])
})

it('restores the suggestion when undo recreates its entire parent block', async () => {
  const doc = await seedDuplicate()
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  const group = fragment.get(0)
  if (!(group instanceof Y.XmlElement)) throw new Error('missing group')
  const stop = bindSuggestionUndo(Y, fragment)
  const undo = new Y.UndoManager(fragment)
  group.delete(0, 1)
  undo.undo()
  stop()
  undo.destroy()
  expect(paragraph(doc).toString()).toBe('Alpha first. Alpha second.')
  await getCrdtProvider().whenPersisted(NOTE)
  await closeProvider()
  expect(await project()).toBe(DUPLICATE)
})

it('compacts a reopened provider after the last remapped suggestion was resolved', async () => {
  const doc = await seedDuplicate()
  const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
  const stop = bindSuggestionUndo(Y, fragment)
  const undo = new Y.UndoManager(fragment)
  paragraph(doc).delete(0, 5)
  undo.undo()
  stop()
  undo.destroy()
  expect(doc.getMap('criticMarkupUndoAnchors').size).toBe(1)
  doc.getArray(CRITIC_MARKUP_MARKS_ARRAY).delete(0, 1)
  await getCrdtProvider().whenPersisted(NOTE)
  await closeProvider()
  const reopened = await openDoc()
  const result = compactYDoc(reopened, CRDT_FRAGMENT_NAME)
  expect(result).not.toBeNull()
  const copy = new Y.Doc()
  Y.applyUpdate(copy, result!.compacted)
  expect(copy.share.has('criticMarkupUndoAnchors')).toBe(false)
  expect(readCriticMarkupMarksFromYDoc(copy)).toEqual([])
  expect(paragraph(copy).toString()).toBe('Alpha first. Alpha second.')
})

it('reports an incomplete remap instead of falling back to inline or offsets', async () => {
  const doc = await openAfterRemotePrefix()
  const marks = doc.getArray<Record<string, unknown>>(CRITIC_MARKUP_MARKS_ARRAY)
  const item = Y.createRelativePositionFromTypeIndex(marks, 0).item!
  const mark = marks.get(0)
  const map = doc.getMap('criticMarkupUndoAnchors')
  const key = `${item.client}:${item.clock}`
  map.set(key, { anchorStart: mark.anchorStart })
  const result = await serializeNoteBody(
    doc,
    {},
    { yDocToMarkdown, yDocToMarkdownWithWritingRanges }
  )
  expect(result?.criticMarks.unplaced).toEqual([mark.id])
  expect(result?.criticMarks.moves).toEqual([])
  await closeProvider()
  expect(await project()).toBe('Hi Alpha.\n')
  const reopened = await openDoc()
  expect(reopened.getArray(CRITIC_MARKUP_MARKS_ARRAY).get(0)).toEqual(mark)
  expect(reopened.getMap('criticMarkupUndoAnchors').get(key)).toEqual({
    anchorStart: mark.anchorStart
  })
})

it('keeps a formatted suggestion on the surviving copy through undo and reopen', async () => {
  const body = '**{~~Old~>Alpha~~}** Alpha.\n'
  seedFile(body)
  const peer = new Y.Doc()
  const fragment = peer.getXmlFragment(CRDT_FRAGMENT_NAME)
  expect(await markdownToYFragment(body, fragment, FILE)).toBe(true)
  const text = paragraph(peer)
  const stop = bindSuggestionUndo(Y, fragment)
  const undo = new Y.UndoManager(fragment)
  text.delete(0, 5)
  undo.undo()
  stop()
  undo.destroy()
  expect.soft(peer.getMap('criticMarkupUndoAnchors').size).toBe(1)
  expect(await project(Y.encodeStateAsUpdate(peer))).toBe(body)
  const before = Y.encodeStateVector(peer)
  text.insert(0, 'Hi ', {})
  expect(await project(Y.encodeStateAsUpdate(peer, before))).toBe('Hi ' + body)
})

it('does not project an ambiguous legacy duplicate at the original offset after deletion', async () => {
  seedFile('{++Alpha++} Alpha.\n')
  const peer = new Y.Doc()
  expect(
    await markdownToYFragment('Alpha Alpha.\n', peer.getXmlFragment(CRDT_FRAGMENT_NAME), FILE)
  ).toBe(true)
  const text = paragraph(peer)
  const mark = { id: 'legacy', kind: 'addition', visibleText: 'Alpha', start: 0, end: 5 }
  peer.getArray(CRITIC_MARKUP_MARKS_ARRAY).push([mark])
  text.delete(0, 6)
  expect(await project(Y.encodeStateAsUpdate(peer))).toBe('Alpha.\n')
  expect(await project()).toBe('Alpha.\n')
  expect(readCriticMarkupMarksFromYDoc(await openDoc())).toEqual([mark])
})

it('excludes insertions at both boundaries across remote writes and reopen', async () => {
  const doc = await openAfterRemotePrefix()
  const peer = new Y.Doc()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
  await closeProvider()
  const before = Y.encodeStateVector(peer)
  const text = paragraph(peer)
  text.insert(3, 'A new ')
  text.insert(14, ' after')
  expect(await project(Y.encodeStateAsUpdate(peer, before))).toBe(
    'Hi A new {~~Old~>Alpha~~} after.\n'
  )
  const next = Y.encodeStateVector(peer)
  text.insert(0, 'Again: ')
  expect(await project(Y.encodeStateAsUpdate(peer, next))).toBe(
    'Again: Hi A new {~~Old~>Alpha~~} after.\n'
  )
})

it('never replaces a live suggestion on text undo over a concurrent resolution', async () => {
  const doc = await openAfterRemotePrefix()
  const base = Y.encodeStateAsUpdate(doc)
  const vector = Y.encodeStateVector(doc)
  const [mark] = readCriticMarkupMarksFromYDoc(doc)
  const resolve = edit(doc, (peer) => updateCriticMarkupMarksInYDoc(peer, { remove: [mark.id] }))
  const unbind = bindSuggestionUndo(Y, doc.getXmlFragment(CRDT_FRAGMENT_NAME))
  const undo = new Y.UndoManager(doc.getXmlFragment(CRDT_FRAGMENT_NAME))
  paragraph(doc).delete(3, 5)
  undo.undo()
  expect(paragraph(doc).toString()).toBe('Hi Alpha.')
  expect(await writeFileNow(doc)).toBe('Hi {~~Old~>Alpha~~}.\n')
  const restored = Y.encodeStateAsUpdate(doc, vector)
  unbind()
  undo.destroy()
  await closeProvider()
  const persisted = await openDoc()
  expect(await writeFileNow(persisted)).toBe('Hi {~~Old~>Alpha~~}.\n')
  for (const order of [
    [resolve, restored],
    [restored, resolve]
  ]) {
    const receiver = new Y.Doc()
    Y.applyUpdate(receiver, base)
    for (const delta of order) Y.applyUpdate(receiver, delta)
    const reopened = new Y.Doc()
    Y.applyUpdate(reopened, Y.encodeStateAsUpdate(receiver))
    expect(paragraph(reopened).toString()).toBe('Hi Alpha.')
    expect(reopened.getArray(CRITIC_MARKUP_MARKS_ARRAY).toArray()).toEqual([])
  }
})

function edit(doc: Y.Doc, change: (copy: Y.Doc) => void): Uint8Array {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  change(copy)
  return Y.encodeStateAsUpdate(copy, Y.encodeStateVector(doc))
}

it.each(['local', 'mixed'])(
  'does not resurrect a concurrent resolution after a %s edit (#4425)',
  async (pass) => {
    const doc = await openAfterRemotePrefix()
    const provider = getCrdtProvider()
    const base = Y.encodeStateAsUpdate(doc)
    const [alpha] = readCriticMarkupMarksFromYDoc(doc)
    const resolution = edit(doc, (peer) =>
      updateCriticMarkupMarksInYDoc(peer, { remove: [alpha.id] })
    )
    const updates: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => updates.push(update))
    provider.applyIpcUpdate(
      NOTE,
      edit(doc, (editor) => paragraph(editor).insert(9, ' Next.')),
      1
    )
    if (pass === 'mixed') {
      provider.applyRemoteUpdate(
        NOTE,
        edit(doc, (peer) => paragraph(peer).insert(0, 'Again: '))
      )
    }
    const prefix = pass === 'mixed' ? 'Again: Hi ' : 'Hi '
    const beforePass = updates.length
    expect(await writeFileNow(doc)).toBe(prefix + '{~~Old~>Alpha~~}. Next.\n')
    expect.soft(updates).toHaveLength(beforePass)

    for (const exchange of [
      [resolution, ...updates],
      [...updates, resolution]
    ]) {
      const receiver = new Y.Doc()
      Y.applyUpdate(receiver, base)
      for (const update of exchange) Y.applyUpdate(receiver, update)
      expect.soft(receiver.getArray(CRITIC_MARKUP_MARKS_ARRAY).toArray()).toEqual([])
      expect(paragraph(receiver).toString()).toBe(prefix + 'Alpha. Next.')
    }

    provider.applyRemoteUpdate(NOTE, resolution)
    expect.soft(await writeFileNow(doc)).toBe(prefix + 'Alpha. Next.\n')
    await closeProvider()
    const reopened = await openDoc()
    expect(reopened.getArray(CRITIC_MARKUP_MARKS_ARRAY).toArray()).toEqual([])
  }
)

it.each([
  { kind: 'comment', markup: '{==pha==}{>>id=live;type=comment | Check<<}' },
  { kind: 'addition', markup: '{++pha++}' }
] as const)('keeps the projected $kind over an overlapping inference', async ({ kind, markup }) => {
  const doc = await openAfterRemotePrefix()
  const provider = getCrdtProvider()
  const [alpha] = readCriticMarkupMarksFromYDoc(doc)
  const live = {
    id: 'live',
    kind,
    start: 5,
    end: 8,
    visibleText: 'pha',
    ...(kind === 'comment' ? { body: 'Check' } : {})
  }
  provider.applyIpcUpdate(
    NOTE,
    edit(doc, (editor) => updateCriticMarkupMarksInYDoc(editor, { upsert: [live] })),
    1
  )
  provider.applyRemoteUpdate(
    NOTE,
    edit(doc, (peer) => paragraph(peer).insert(0, 'Again: '))
  )
  const changed = vi.fn()
  doc.on('update', changed)
  expect.soft(await writeFileNow(doc)).toBe('Again: Hi Al' + markup + '.\n')
  expect(changed).toHaveBeenCalledTimes(1)
  await closeProvider()
  const reopened = await openDoc()
  expect(reopened.getArray(CRITIC_MARKUP_MARKS_ARRAY).toArray()).toEqual([
    alpha,
    { ...live, start: 12, end: 15 }
  ])
})

it('preserves anchored suggestions when a note combines block syntax with writing ranges', async () => {
  const initial = '<!--ghost-->Ghost<!--/ghost--> {~~Old~>Alpha~~} end.\n'
  const withHeading = initial + '\n# Heading\n'
  const doc = new Y.Doc()
  expect(await markdownToYFragment(initial, doc.getXmlFragment(CRDT_FRAGMENT_NAME))).toBe(true)
  expect(readCriticMarkupMarksFromYDoc(doc, Y)[0]).toHaveProperty('anchorStart')
  expect(await replaceDocBody(doc, NOTE, withHeading)).toBe(true)
  const body = await serializeNoteBody(doc, {}, { yDocToMarkdown, yDocToMarkdownWithWritingRanges })
  expect(body).not.toBeNull()
  expect(body!.criticMarks.unplaced).toEqual([])
  expect(body!.markdown).toContain('<!--ghost-->Ghost<!--/ghost-->')
  expect(body!.markdown).toContain('{~~Old~>Alpha~~}')
  expect(body!.markdown).toContain('# Heading')
})

it('refuses stale canonical offsets when writing sentinels alter serialized plain text', async () => {
  const initial = '<!--ghost-->Ghost<!--/ghost--> {~~Old~>Alpha~~} end.\n'
  const withHeading = initial + '\n# Heading\n'
  const doc = new Y.Doc()
  expect(await markdownToYFragment(initial, doc.getXmlFragment(CRDT_FRAGMENT_NAME))).toBe(true)
  const [mark] = readCriticMarkupMarksFromYDoc(doc, Y)
  expect(mark).toHaveProperty('anchorStart')
  expect(await replaceDocBody(doc, NOTE, withHeading)).toBe(true)
  const firstParagraph = paragraph(doc)
  doc.transact(() => {
    firstParagraph.format(0, 5, { code: true })
    firstParagraph.insert(4, '`', { code: true })
    firstParagraph.delete(5, 1)
  })
  const body = await serializeNoteBody(doc, {}, { yDocToMarkdown, yDocToMarkdownWithWritingRanges })
  expect(body).not.toBeNull()
  expect(body!.criticMarks.unplaced).toEqual([mark.id])
  expect(body!.markdown).not.toContain('{~~Old~>pha')
})
