/**
 * Opening a note must not rewrite it (#1434, phase 3 of #1427).
 *
 * ## The loop this file exists to close
 *
 * Main parses the vault file into the shared Y.Doc
 * (`crdt-provider.seedFromMarkdown` -> `markdownToYFragment`) and promotes
 * `[[X]]` to a `wikiLink` NODE right after the parse (`normalizeWikiLinks` in
 * `prepareFragmentSeed`, #6673). The renderer runs the same normalizer on every
 * change event (`use-editor-sync.ts`'s `handleChange`), and must find nothing
 * left to do. Write-back serializes the node back to `[[X]]` text, and the
 * round trip has to be shown to CONVERGE.
 *
 * Byte stability is the user-visible contract — opening a note may not modify
 * it — and it is what protects Obsidian fidelity.
 *
 * ## What this file drives for real, and what it stands in for
 *
 * REAL: `markdownToYFragment` (the parser the collaborative path actually
 * uses), `yFragmentToBlocks` / `blocksToYFragment`, `yDocToMarkdown`, the
 * editor's `normalizeWikiLinks`, and the whole of `performWriteback` —
 * including its byte-compare — against real `vault/frontmatter`,
 * `vault/file-ops` and real files in a temp vault.
 *
 * STOOD IN FOR: the BlockNote editor instance and y-prosemirror's ProseMirror
 * <-> Y.Doc binding. `applyRendererPromotion` below reads the fragment as
 * blocks, runs the editor's normalizer, and writes the result back — which is
 * what `editor.replaceBlocks(editor.document, normalized.blocks)` does through
 * the binding, minus the minimal-delta diffing (irrelevant to the resulting
 * bytes). The other half of that seam — that a REAL mounted editor bound to a
 * REAL Y.Doc promotes exactly once and leaves the node in the doc — is driven
 * in the renderer suite, in
 * `renderer/src/components/note/content-area/wiki-link-collab-promotion.test.ts`.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import type { Block } from '@blocknote/core'
import { CRDT_FRAGMENT_NAME } from '@memry/contracts/ipc-crdt'
import { writeMarkdownSourceToYDoc } from '@memry/shared/markdown-source'

// The editor's promotion rule, the one main's seed also runs. Imported, not
// copied: a copy here would converge with itself and prove nothing.
import { normalizeWikiLinks } from '@memry/editor-schema/inline'
import type * as FileOpsModule from '../vault/file-ops'

const mocks = vi.hoisted(() => ({
  vaultRoot: '',
  noteRow: null as Record<string, unknown> | null,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  atomicWrites: [] as Array<{ absolutePath: string; content: string }>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, payload: unknown) => mocks.sent.push({ channel, payload })
        }
      }
    ]
  }
}))

vi.mock('../lib/logger', () => ({ createLogger: () => mocks.logger }))

// crdt-provider itself reaches for `app.getPath` and the CRDT store; write-back
// only ever asks it "is there a newer doc for this note?".
vi.mock('./crdt-provider', () => ({
  getCrdtProvider: () => ({ holdsDoc: () => true, getDoc: () => undefined, close: vi.fn() })
}))

vi.mock('../telemetry/diagnostics', () => ({ trackMainError: vi.fn(), trackMainLog: vi.fn() }))

vi.mock('../database/client', () => ({
  getIndexDatabase: () => ({ kind: 'index-db' }),
  getDatabase: () => ({ kind: 'data-db' })
}))

vi.mock('@main/database/queries/notes', () => ({
  getNoteCacheById: () => mocks.noteRow,
  getNoteCacheByPath: () => mocks.noteRow,
  updateNoteCache: (_db: unknown, _id: string, patch: Record<string, unknown>) => {
    if (mocks.noteRow) mocks.noteRow = { ...mocks.noteRow, ...patch }
  }
}))

vi.mock('@memry/storage-data', () => ({ getNoteMetadataById: () => null }))

// The real one re-measures the bytes it just wrote, and the write-back's guard
// reads that hash on the next pass. Stubbing it to nothing would make a second
// open look like an external edit and stop writing.
vi.mock('../vault/note-sync', () => ({
  syncNoteToCache: vi.fn((_db: unknown, note: { fileContent: string }) => {
    mocks.noteRow = { ...mocks.noteRow, contentHash: generateContentHash(note.fileContent) }
  }),
  deleteNoteFromCache: vi.fn()
}))

vi.mock('../projections', () => ({ flushProjectionEvents: vi.fn() }))

vi.mock('@memry/app-core/reminders', () => ({ createRemindersService: () => ({}) }))

vi.mock('../notes/note-date-reminders', () => ({
  syncNoteDateReminders: vi.fn(),
  clearNoteDateReminders: vi.fn()
}))

vi.mock('./local-mutations', () => ({
  enqueueLocalSyncCreate: vi.fn(),
  enqueueLocalSyncDelete: vi.fn(),
  enqueueLocalSyncUpdate: vi.fn()
}))

// Real path math and real snapshots would need the vault singleton and the
// index DB; the note's absolute path is the only thing write-back needs here.
vi.mock('../vault/note-snapshots', async () => await import('../vault/notes'))
vi.mock('../vault/notes-versions', async () => await import('../vault/notes'))
vi.mock('../vault/notes-crud', async () => await import('../vault/notes'))
vi.mock('../vault/notes-io', async () => await import('../vault/notes'))
vi.mock('../vault/notes', () => ({
  getVaultRoot: () => mocks.vaultRoot,
  getDefaultNoteDir: () => path.join(mocks.vaultRoot, 'notes'),
  toRelativePath: (absolute: string) => path.relative(mocks.vaultRoot, absolute),
  toAbsolutePath: (relative: string) => path.join(mocks.vaultRoot, relative),
  maybeCreateSignificantSnapshot: () => null
}))

// REAL file ops, wrapped so the suite can assert that write-back never wrote —
// "the file is byte-identical" and "no write happened" are different claims,
// and the second is the one the user feels (no mtime churn, no snapshot, no
// sync push).
vi.mock('../vault/file-ops', async () => {
  const actual = await vi.importActual<typeof FileOpsModule>('../vault/file-ops')
  return {
    ...actual,
    atomicWrite: async (absolutePath: string, content: string) => {
      mocks.atomicWrites.push({ absolutePath, content })
      return actual.atomicWrite(absolutePath, content)
    }
  }
})

import {
  blocksToYFragment,
  findUnrepresentableNodes,
  markdownToYFragment,
  yDocToMarkdown,
  yFragmentToBlocks
} from './blocknote-converter'
import { generateContentHash, parseNote } from '../vault/frontmatter'
import {
  cancelPendingWritebacks,
  flushPendingWritebacks,
  getWritebackDebugState,
  resetWritebackState,
  scheduleWriteback
} from './crdt-writeback'

const NOTE_ID = 'byte-stability-note'
const REL_PATH = path.join('notes', 'Byte Stability.md')

/**
 * Every fixture the issue names, plus the block shapes whose `parse` rules were
 * the sharp edge in #1428: a wiki link is one element inside a list item, a
 * quote and a table cell, and a text-matching parse claims the whole element.
 *
 * Wiki links carrying an inline MARK are in here as of #1439. They used to be
 * deliberately absent, because opening the note DELETED the mark from the vault
 * file; the marks now ride in the node's props when the link is the whole
 * styled run, and the promotion declines outright when it is not. Both halves
 * are fixtures below — the acceptance table of #1439 is rows 1-5 of this list
 * plus the unmarked `[[Wiki Link]]` guard.
 */
const FIXTURES: ReadonlyArray<readonly [string, string]> = [
  // #1439's acceptance table, in order. The first three promote and carry the
  // mark in props; the fourth is the narrowing — the link sits inside a longer
  // marked phrase, so it is left as literal text and the file is untouched.
  ['bold around the whole link', '**[[Meeting]]**'],
  ['strikethrough around the whole link', '~~[[Meeting]]~~'],
  ['italic around the whole link', '*[[A]]*'],
  ['a wiki link inside a marked phrase', '~~Cancelled: [[Meeting]]~~'],
  ['a wiki link inside a bolded sentence', '**See [[Roadmap]] for details**'],
  ['an aliased link, marked', '**[[Roadmap|the plan]]**'],
  ['a wiki link in a sentence', 'See [[Wiki Link]] for details.'],
  ['a wiki link alone in its block', '[[Wiki Link]]'],
  // Link-card display settings (#2845): the marker line has to survive the
  // seed (text link), the renderer promotion and the write-back unchanged.
  [
    'a link card with every setting',
    '<!-- link-card:{"size":"medium","cover":true,"preview":true} -->\n[[Wiki Link]]'
  ],
  ['a link card with one setting', '<!-- link-card:{"size":"small"} -->\n[[Wiki Link]]'],
  [
    'a bold aliased link card',
    '<!-- link-card:{"cover":true} -->\n**[[Roadmap|the plan]]**\n\nAfter it.'
  ],
  ['an aliased wiki link', 'See [[Roadmap|the plan]] today.'],
  ['a wiki link per list item', '- [[A]]\n- [[B]]'],
  ['a wiki link in a quote', '> [[Quoted]]'],
  ['a wiki link inside an inline code span', 'Use `see [[D]]` here.'],
  ['a wiki link that is a whole inline code span', 'Use `[[D]]` here.'],
  // BlockNote serializes inline content inside a TABLE through the spec's
  // `render`, not `toExternalHTML`, so main's serialization-only variant has to
  // emit the marks from both halves or a marked link in a cell loses them.
  ['a marked wiki link in a table cell', '| **[[A]]** | b |\n| --------- | - |\n| c         | d |'],
  // Table cells are the case the server spec's `render` has to get right —
  // BlockNote serializes inline content inside a table through `render`, not
  // `toExternalHTML`. The separator row is written pre-padded because remark
  // normalizes `| --- |` to the column width on the way out; that is a
  // pre-existing normalization of the markdown serializer, not this loop.
  ['a wiki link in a table cell', '| [[A]] | b |\n| ----- | - |\n| c     | d |'],
  ['a hash tag', 'Tagged #hashtag here.'],
  ['a date mention token', '((date:eyJhbmNob3JJZCI6ImExIn0)) leftover token.'],
  ['a callout', '> [!info]\n> Heads up'],
  ['a wiki link in a callout', '> [!info]\n> See [[A]] here'],
  ['a closed callout', '> [!info]-\n> Heads up'],
  ['an open callout', '> [!info]+\n> Heads up'],
  // Every custom block whose on-disk form is a marker (#2306). The 0.51
  // serializer drops any DOM node that is not an element or text, which is how
  // the file block's comment marker and the cell checkbox's `<input>` would
  // have vanished; these pin the whole collaborative open, not just the
  // converter.
  ['a youtube embed marker', '![embed](https://www.youtube.com/watch?v=dQw4w9WgXcQ)'],
  ['a bookmark marker', '![bookmark](https://example.com/a)'],
  [
    'a file marker',
    '<!-- file:{"url":"memry-file://local/v/a/x.pdf","name":"x.pdf","size":1234,"mimeType":"application/pdf"} -->'
  ],
  ['a task block line', '- [ ] a task {task:t1}'],
  ['a math block', '$$\nE = mc^2\n$$'],
  ['a whiteboard marker', '![whiteboard](memry://canvas/V1StGXR8_Z5jdHi6B-myT)'],
  [
    'a checkbox and an image in table cells',
    '| a        | b               |\n| -------- | --------------- |\n| [x] done | ![alt](img.png) |'
  ],
  [
    'an aliased wiki link in a table cell',
    '| a                     | b |\n| --------------------- | - |\n| [[Roadmap\\|the plan]] | c |'
  ],
  // A block nested under a list item (#2365).
  [
    'a callout nested under a list item',
    '- parent\n\n<!-- memry:block-nesting-level=1 -->\n\n> [!info]\n> Heads up\n\n<!-- memry:block-nesting-level=0 -->'
  ],
  [
    'a task block nested under a list item',
    '- parent\n\n<!-- memry:block-nesting-level=1 -->\n\n- [ ] a task {task:t1}\n\n<!-- memry:block-nesting-level=0 -->'
  ],
  [
    'the whole set in one note',
    [
      '# Weekly',
      '',
      'See [[Wiki Link]] and #hashtag on ((date:eyJhbmNob3JJZCI6ImExIn0)).',
      '',
      '- [[A]]',
      '- [[B]]',
      '',
      '> [!info]',
      '> Heads up'
    ].join('\n')
  ]
]

function fragmentOf(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(CRDT_FRAGMENT_NAME)
}

/** How many `wikiLink` elements the LIVE doc holds right now. */
function countWikiLinkNodes(doc: Y.Doc): number {
  let count = 0
  const visit = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      const element = child as Y.XmlElement
      if (typeof element.nodeName !== 'string') continue
      if (element.nodeName === 'wikiLink') count++
      visit(element)
    }
  }
  visit(fragmentOf(doc))
  return count
}

/**
 * `handleChange`'s first act, applied to the shared doc.
 *
 * `use-editor-sync.ts` runs `normalizeWikiLinks(editor.document)` on every
 * change and, when it changed anything, calls `editor.replaceBlocks` — which
 * y-prosemirror turns into a write on the bound fragment. Returns whether the
 * renderer would have replaced the document, which is the "did it promote"
 * signal the convergence question is about.
 */
async function applyRendererPromotion(doc: Y.Doc): Promise<boolean> {
  const fragment = fragmentOf(doc)
  const blocks = await yFragmentToBlocks(fragment)
  expect(blocks).not.toBeNull()

  const normalized = normalizeWikiLinks(blocks as Block[])
  if (!normalized.didChange) return false

  doc.transact(() => {
    fragment.delete(0, fragment.length)
    blocksToYFragment(normalized.blocks, fragment)
  })
  return true
}

/** `crdt-provider.seedFromMarkdown`: parse the vault file, but only once. */
async function openNote(absolutePath: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  const raw = fs.readFileSync(absolutePath, 'utf8')
  const parsed = parseNote(raw, absolutePath)
  const ok = await markdownToYFragment(parsed.content, fragmentOf(doc), REL_PATH)
  expect(ok).toBe(true)
  // The seed records the hash of the bytes it built the doc from, so the
  // write-back knows this file has been read. Without it the write-back
  // correctly refuses to touch a file nothing here has looked at (#1909), and
  // every case in this file would pass by never saving at all.
  if (mocks.noteRow) mocks.noteRow = { ...mocks.noteRow, contentHash: generateContentHash(raw) }
  return doc
}

/** Arm the real debounced write-back and run it now. */
async function runWriteback(doc: Y.Doc): Promise<void> {
  scheduleWriteback(NOTE_ID, doc, 'local')
  await flushPendingWritebacks()
}

function seedVaultNote(body: string): string {
  const absolutePath = path.join(mocks.vaultRoot, REL_PATH)
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true })
  fs.writeFileSync(absolutePath, body, 'utf8')
  return absolutePath
}

beforeEach(() => {
  mocks.vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-byte-stability-'))
  mocks.sent.length = 0
  mocks.atomicWrites.length = 0
  mocks.noteRow = {
    id: NOTE_ID,
    path: REL_PATH,
    title: 'Byte Stability',
    createdAt: '2026-01-01T00:00:00.000Z',
    localOnly: false,
    emoji: null,
    fileType: 'markdown',
    date: null
  }
  vi.stubEnv('NODE_ENV', 'test')
})

afterEach(() => {
  cancelPendingWritebacks()
  resetWritebackState()
  vi.unstubAllEnvs()
  fs.rmSync(mocks.vaultRoot, { recursive: true, force: true })
})

describe('opening a note with collaboration active does not rewrite it', () => {
  it.each(FIXTURES)('%s', async (_name, body) => {
    // #given a vault note as it exists on disk today
    const absolutePath = seedVaultNote(body)

    // #when it is opened on the collaborative path and write-back runs
    const doc = await openNote(absolutePath)
    const promoted = await applyRendererPromotion(doc)
    await runWriteback(doc)

    // #then the editor found nothing to promote — main's seed already holds
    // every node it would have written (#6673) — the file was not written at
    // all, and its bytes are unchanged
    expect(promoted).toBe(false)
    expect(mocks.atomicWrites).toEqual([])
    expect(fs.readFileSync(absolutePath, 'utf8')).toBe(body)
    expect(getWritebackDebugState(NOTE_ID)?.lastMarkdown).toBe(body)
  })
})

describe('repeated open -> write-back cycles converge', () => {
  /**
   * Six, not two. Two passes cannot tell "converged" apart from "grows by a
   * constant", and a length that repeats once can still be the second term of a
   * sequence that moves again on the third. The #1439 attempt this one replaces
   * grew by exactly four characters per pass (26→30→34→38→42→46).
   */
  const PASSES = 6

  it.each(FIXTURES)('%s is a fixed point from the first pass', async (_name, body) => {
    // #given
    const absolutePath = seedVaultNote(body)
    const lengths: number[] = [body.length]

    // #when the note is closed and reopened five times, each open re-seeding the
    // shared doc from the file exactly as a fresh device would
    for (let pass = 0; pass < PASSES; pass++) {
      const doc = await openNote(absolutePath)
      await applyRendererPromotion(doc)
      await runWriteback(doc)
      lengths.push(fs.readFileSync(absolutePath, 'utf8').length)
    }

    // #then every pass produced the same bytes, and none of them wrote
    expect(lengths).toEqual(Array<number>(PASSES + 1).fill(body.length))
    expect(fs.readFileSync(absolutePath, 'utf8')).toBe(body)
    expect(mocks.atomicWrites).toEqual([])
  })

  it('a doc that stays open converges after one promotion', async () => {
    // #given a note held open, with the renderer firing change after change —
    // the tab is never closed, so the doc is seeded once
    const body = 'See [[Wiki Link]] and #hashtag today.'
    const absolutePath = seedVaultNote(body)
    const doc = await openNote(absolutePath)

    // #when
    const promotions: boolean[] = []
    for (let pass = 0; pass < PASSES; pass++) {
      promotions.push(await applyRendererPromotion(doc))
      await runWriteback(doc)
    }

    // #then no change promotes: main seeded the node, so the document is in
    // canonical form before the editor's first change event (#6673)
    expect(promotions).toEqual([false, false, false, false, false, false])
    expect(fs.readFileSync(absolutePath, 'utf8')).toBe(body)
    expect(mocks.atomicWrites).toEqual([])
  })
})

/**
 * #1454 and the doc's stale tag array. The file owns its `tags:` list. The
 * doc's `tags` array can hold body tags (a doc an older build seeded from the
 * index, which merges the body's `#hashtag`s in) or an old header (a header
 * edit made while the note was closed never reaches its stored doc), and
 * write-back must write neither over the file.
 */
describe('the tag array never rewrites the file it writes back to', () => {
  /** What `CrdtProvider.initForNote` does with the tags it is handed. */
  function seedTagArray(doc: Y.Doc, tags: string[]): void {
    const tagArray = doc.getArray('tags')
    doc.transact(() => {
      if (tags.length > 0) tagArray.push(tags)
    })
  }

  it('a body tag an older build put in the array does not join the header', async () => {
    const body = 'Tagged #hashtag here.'
    const absolutePath = seedVaultNote(body)
    const doc = await openNote(absolutePath)

    seedTagArray(doc, ['hashtag'])
    await runWriteback(doc)

    expect(mocks.atomicWrites).toEqual([])
    expect(fs.readFileSync(absolutePath, 'utf8')).toBe(body)
  })

  it('an array left over from before a closed-note rename does not revert it', async () => {
    const body = ['---', 'tags:', '  - renamed', '---', 'Body text.'].join('\n')
    const absolutePath = seedVaultNote(body)
    const doc = await openNote(absolutePath)

    seedTagArray(doc, ['original'])
    await runWriteback(doc)

    expect(fs.readFileSync(absolutePath, 'utf8')).toContain('- renamed')
    expect(fs.readFileSync(absolutePath, 'utf8')).not.toContain('original')
  })

  it('a tags: block the file already declares survives a round trip unwritten', async () => {
    // No blank line after the closing `---`: that is the form `serializeNote`
    // writes, and this test is about tags, not about frontmatter spacing.
    const body = ['---', 'tags:', '  - Declared', '---', 'Tagged #hashtag here.'].join('\n')
    const absolutePath = seedVaultNote(body)
    const doc = await openNote(absolutePath)

    seedTagArray(doc, ['Declared'])
    await runWriteback(doc)

    expect(mocks.atomicWrites).toEqual([])
    expect(fs.readFileSync(absolutePath, 'utf8')).toBe(body)
  })
})

describe('the canonical form of a wiki link inside the CRDT', () => {
  it('main seeds the shared doc with the node, in every block shape (#6673)', async () => {
    // #given a note written on disk, outside the app, that no editor has opened
    const absolutePath = seedVaultNote(
      [
        'See [[A]] here.',
        '',
        '- [[A]]',
        '',
        '> [[A]]',
        '',
        '| [[A]] | b |',
        '| ----- | - |',
        '| c     | d |'
      ].join('\n')
    )

    // #when main parses it for the collaborative path — the doc every device
    // receives over sync
    const doc = await openNote(absolutePath)

    // #then each link is a node, the list, quote and table around it survive,
    // and no `[[` text is left for a receiving device to show raw
    expect(countWikiLinkNodes(doc)).toBe(4)
    const blocks = (await yFragmentToBlocks(fragmentOf(doc))) as Block[]
    expect(blocks.map((block) => block.type)).toEqual([
      'paragraph',
      'bulletListItem',
      'quote',
      'table'
    ])
    expect(JSON.stringify(blocks)).not.toContain('[[')
  })

  it('a code span that is just the link promotes, one holding more stays text (#6673)', async () => {
    // #given a code span that is exactly one wiki link, and one with more in it
    const linkOnly = await openNote(seedVaultNote('Use `[[D]]` here.'))
    const phrase = await openNote(seedVaultNote('Use `see [[D]]` here.'))

    // #then only the span that is the whole link is a node (it carries `code`)
    expect(countWikiLinkNodes(linkOnly)).toBe(1)
    expect(countWikiLinkNodes(phrase)).toBe(0)
  })

  it('the node is what the doc keeps, and the file keeps the text', async () => {
    // #given
    const absolutePath = seedVaultNote('See [[Wiki Link]] for details.')
    const doc = await openNote(absolutePath)

    // #when the editor opens it
    expect(await applyRendererPromotion(doc)).toBe(false)

    // #then the NODE is the doc's canonical form and the TEXT is the file's
    expect(countWikiLinkNodes(doc)).toBe(1)
    expect(await yDocToMarkdown(doc)).toBe('See [[Wiki Link]] for details.')
  })

  it('the editor still promotes a doc an older build seeded with text', async () => {
    // #given a doc whose fragment holds `[[X]]` as text, as every build before
    // #6673 seeded it
    const doc = new Y.Doc()
    const textBlocks = [
      { id: 'p1', type: 'paragraph', props: {}, content: 'See [[Wiki Link]] for details.' }
    ] as unknown as Block[]
    expect(blocksToYFragment(textBlocks, fragmentOf(doc))).toBe(true)
    expect(countWikiLinkNodes(doc)).toBe(0)

    // #when the editor opens it, #then it promotes once and stops
    expect(await applyRendererPromotion(doc)).toBe(true)
    expect(countWikiLinkNodes(doc)).toBe(1)
    expect(await applyRendererPromotion(doc)).toBe(false)
  })

  it('reopening a doc that already holds the node does not re-promote it', async () => {
    // #given a note whose shared doc survived the close (the CRDT store keeps
    // it, so `seedFromMarkdown` early-returns on a non-empty fragment)
    const absolutePath = seedVaultNote('See [[Wiki Link]] for details.')
    const doc = await openNote(absolutePath)
    await applyRendererPromotion(doc)

    // #when the note is reopened and the editor fires its first change
    const reopened = new Y.Doc()
    Y.applyUpdate(reopened, Y.encodeStateAsUpdate(doc))
    expect(fragmentOf(reopened).length).toBeGreaterThan(0)

    // #then there is nothing left to promote: a `wikiLink` node carries its
    // target in props, so `[[` never reappears in the document JSON
    expect(await applyRendererPromotion(reopened)).toBe(false)
    await runWriteback(reopened)
    expect(mocks.atomicWrites).toEqual([])
  })
})

describe('write-back does not delete a wiki link from the shared doc', () => {
  it('serializing leaves the live doc untouched', async () => {
    // #given a doc in the state the renderer leaves it in
    const absolutePath = seedVaultNote('See [[Wiki Link]] for details.')
    const doc = await openNote(absolutePath)
    await applyRendererPromotion(doc)
    expect(countWikiLinkNodes(doc)).toBe(1)

    // #when the whole write-back path runs, twice
    const updates: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => updates.push(update))
    await runWriteback(doc)
    expect(countWikiLinkNodes(doc)).toBe(1)
    await runWriteback(doc)

    // #then the node is still there and the doc emitted nothing at all. This is
    // the #1428 regression in its exact shape: y-prosemirror answers a node name
    // its schema cannot build by DELETING the element from the doc, and that
    // delete replicates to every device.
    expect(countWikiLinkNodes(doc)).toBe(1)
    expect(updates).toEqual([])
    expect(findUnrepresentableNodes(doc)).toEqual([])
  })

  it('reading the live fragment as blocks leaves the node in place', async () => {
    // #given — `yFragmentToBlocks` is the one converter entry point that reads
    // the LIVE fragment rather than a detached snapshot, so it is where a schema
    // gap would do its damage
    const absolutePath = seedVaultNote('- [[A]]\n- [[B]]')
    const doc = await openNote(absolutePath)
    await applyRendererPromotion(doc)
    expect(countWikiLinkNodes(doc)).toBe(2)

    // #when
    const blocks = await yFragmentToBlocks(fragmentOf(doc))

    // #then
    expect(blocks).toHaveLength(2)
    expect(countWikiLinkNodes(doc)).toBe(2)
  })
})

/**
 * #1439's acceptance table, driven end to end and asserted as exact strings.
 *
 * Before this landed, a mark on a wiki link was DELETED from the vault file the
 * first time the note was opened — verified at the time against a control run
 * with the promotion step removed, which was flat in every row:
 *
 *   `**[[Meeting]]**`             -> `[[Meeting]]`                 bold DELETED
 *   `~~[[Meeting]]~~`             -> `[[Meeting]]`                 strike DELETED
 *   `*[[A]]*`                     -> `[[A]]`                       italic DELETED
 *   `~~Cancelled: [[Meeting]]~~`  -> `~~Cancelled: ~~[[Meeting]]`  mark BROKEN
 *
 * The fourth was worse than its byte count suggested: GFM requires a closing
 * `~~` not be preceded by whitespace, so `~~Cancelled: ~~` is strikethrough
 * nowhere and the note showed four literal tildes.
 *
 * All five rows are now fixed points from pass zero. The cost is deliberate:
 * the link inside a longer marked phrase gets no chip, because promoting it
 * there is what produced markdown GFM cannot parse.
 */
describe('a marked wiki link is a fixed point (#1439)', () => {
  const PASSES = 6

  it.each([
    ['bold around the whole link', '**[[Meeting]]**'],
    ['strikethrough around the whole link', '~~[[Meeting]]~~'],
    ['italic around the whole link', '*[[A]]*'],
    ['a link inside a longer struck phrase', '~~Cancelled: [[Meeting]]~~'],
    // The byte-stability guard: the unmarked link is what every existing vault
    // is full of, and it must be untouched by all of the above.
    ['an unmarked link', '[[A]]']
  ])('%s is unchanged after six opens', async (_name, body) => {
    // #given the note as it sits on disk
    const absolutePath = seedVaultNote(body)
    const lengths: number[] = [body.length]
    const contents: string[] = []

    // #when it is opened and written back six times
    for (let pass = 0; pass < PASSES; pass++) {
      const doc = await openNote(absolutePath)
      await applyRendererPromotion(doc)
      await runWriteback(doc)
      const current = fs.readFileSync(absolutePath, 'utf8')
      lengths.push(current.length)
      contents.push(current)
    }

    // #then every pass produced the seed bytes exactly, and nothing was written
    expect(contents).toEqual(Array<string>(PASSES).fill(body))
    expect(lengths).toEqual(Array<number>(PASSES + 1).fill(body.length))
    expect(mocks.atomicWrites).toEqual([])
  })

  it('the link is still a chip when the mark covers the whole run', async () => {
    // #given
    const absolutePath = seedVaultNote('**[[Meeting]]**')

    // #when
    const doc = await openNote(absolutePath)
    expect(await applyRendererPromotion(doc)).toBe(false)

    // #then the doc holds a real node — the point of carrying the marks in
    // props rather than declining everywhere — and it writes the seed bytes
    expect(countWikiLinkNodes(doc)).toBe(1)
    expect(await yDocToMarkdown(doc)).toBe('**[[Meeting]]**')
  })

  it('a link inside an inline code span stays text (#6673)', async () => {
    // #given / #when
    const doc = await openNote(seedVaultNote('Use `see [[D]]` here.'))

    // #then code is literal: neither main's seed nor the editor promotes it
    expect(countWikiLinkNodes(doc)).toBe(0)
    expect(await applyRendererPromotion(doc)).toBe(false)
    expect(await yDocToMarkdown(doc)).toBe('Use `see [[D]]` here.')
  })

  it('the link inside a longer marked phrase is deliberately NOT promoted', async () => {
    // #given
    const absolutePath = seedVaultNote('~~Cancelled: [[Meeting]]~~')

    // #when
    const doc = await openNote(absolutePath)

    // #then nothing to promote: splitting the strike run is what emitted
    // `~~Cancelled: ~~~~[[Meeting]]~~`, four more characters on every pass. The
    // file wins over the chip.
    expect(await applyRendererPromotion(doc)).toBe(false)
    expect(countWikiLinkNodes(doc)).toBe(0)
    expect(await yDocToMarkdown(doc)).toBe('~~Cancelled: [[Meeting]]~~')
  })
})

describe('known non-convergence, pinned not endorsed', () => {
  it('a note carrying CriticMarkup review marks is rewritten on first open', async () => {
    // #given review marks live in the Y.Doc, not in the fragment, and write-back
    // re-serializes them onto the body. That round trip is not byte-identical.
    let current = 'Plain {==marked==} and {>>note<<} with [[A]].'
    const absolutePath = seedVaultNote(current)
    const lengths: number[] = [current.length]

    // #when opened five times
    for (let pass = 0; pass < 5; pass++) {
      const doc = await openNote(absolutePath)
      await applyRendererPromotion(doc)
      await runWriteback(doc)
      current = fs.readFileSync(absolutePath, 'utf8')
      lengths.push(current.length)
    }

    // #then one rewrite, then a fixed point. Pinned so that dropping
    // `serializeCriticMarkup` from write-back — which deletes every review
    // comment from the note — cannot pass unnoticed the way it did before.
    //
    // 94 rather than the 93 this held before BlockNote 0.51: the space between
    // the comment and the word after it used to be eaten, writing
    // `note<<}with [[A]]`, and the new parser keeps it. One byte more and one
    // less wrong — the rewrite itself is what stays unendorsed.
    expect(lengths).toEqual([45, 94, 94, 94, 94, 94])
    expect(current).toContain('marked')
    expect(current).toContain('note')
    expect(current).toContain('<<} with')
  })

  /**
   * `code` on a wiki link is the one mark that cannot round-trip, and the cause
   * predates this node: BlockNote's markdown PARSER drops every other mark off
   * a run that also carries inline code, so `` `[[A]]` `` parses back as a run
   * of `{ code: true }` and the outer emphasis is gone before promotion ever
   * runs. `` `[[A]]` `` alone is stable; combined with emphasis the DOC loses
   * the bold. Since #1915 the file the user never edited keeps its bytes
   * regardless; the loss is what an edit to that region would write. Pinned
   * as a limitation, not endorsed as correct.
   */
  it('inline code around a link is stable; code combined with bold is flattened in the doc, not the file', async () => {
    // #given
    const stable = seedVaultNote('`[[A]]`')
    const stableDoc = await openNote(stable)
    await applyRendererPromotion(stableDoc)
    await runWriteback(stableDoc)

    // #then code alone holds its bytes
    expect(fs.readFileSync(stable, 'utf8')).toBe('`[[A]]`')
    expect(mocks.atomicWrites).toEqual([])

    // #when the same link also carries bold — the parser flattens it on the way
    // IN, so what reaches the doc is already `{ code: true }` only
    const flattened = seedVaultNote('**`[[A]]`**')
    const doc = await openNote(flattened)
    await applyRendererPromotion(doc)
    await runWriteback(doc)

    // #then the untouched file keeps the author's bytes and nothing is written
    expect(fs.readFileSync(flattened, 'utf8')).toBe('**`[[A]]`**')
    expect(mocks.atomicWrites).toEqual([])

    // #and the document alone, what an edit there would write, has lost the bold
    const houseStyle = new Y.Doc()
    Y.applyUpdate(houseStyle, Y.encodeStateAsUpdate(doc))
    writeMarkdownSourceToYDoc(houseStyle, null)
    expect(await yDocToMarkdown(houseStyle)).toBe('`[[A]]`')
  })
})
