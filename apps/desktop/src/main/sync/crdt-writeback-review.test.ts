import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LeveldbPersistence } from 'y-leveldb'
import * as Y from 'yjs'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import {
  CRITIC_MARKUP_MARKS_ARRAY,
  readCriticMarkupMarksFromYDoc,
  updateCriticMarkupMarksInYDoc
} from '@memry/shared'
import { createTestDataDb, createTestIndexDb, type TestDatabaseResult } from '@tests/utils/test-db'
import { insertNoteCache } from '@main/database/queries/notes'
import { generateContentHash } from '../vault/frontmatter'
import { markdownToYFragment } from './blocknote-converter'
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
    edit: 'delete one of two indistinguishable copies',
    tail: ' Alpha.',
    before: 'Alpha',
    remove: ' Alpha',
    expected: 'Alpha.'
  }
])(
  'only carries a surviving suggestion across reopen: $edit',
  async ({ tail, before, remove, expected }) => {
    const body = '{~~Old~>Alpha~~}' + tail + '\n'
    seedFile(body)
    const peer = new Y.Doc()
    expect(await markdownToYFragment(body, peer.getXmlFragment(CRDT_FRAGMENT_NAME), FILE)).toBe(
      true
    )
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
