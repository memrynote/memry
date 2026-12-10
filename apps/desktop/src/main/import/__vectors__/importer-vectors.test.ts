/**
 * Importer vectors (Step 32, #3549): runs the TypeScript importers over the inputs in
 * `packages/contracts/test-vectors/importers/<source>/input/` and records every write they
 * make. The Rust importers replay the same inputs in
 * `crates/memry-desktop/tests/importer_vectors.rs` and must record the same thing.
 *
 * The writes go to a recording sink instead of the vault: `createImportedNote`,
 * `saveAttachment` and `generateNoteId` are mocked, note ids come from a counter, and every
 * progress snapshot the real import context broadcasts is recorded in the same timeline.
 * `readdir` lists a folder by name, because Node returns the file system's order and the
 * Rust importer sorts. OneNote reads Microsoft Graph from a fixture in its `input/` folder and
 * keeps its import record in a temp vault.
 *
 * `MEMRY_WRITE_VECTORS=1` rewrites the committed files; without it the test fails when they
 * differ. The vectors freeze when the TypeScript importers are deleted: fix the Rust, not the
 * vector.
 */

import { createHash } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { describe, expect, it, vi } from 'vitest'
import { MAX_SKIPPED_REASON_GROUPS } from '@memry/contracts/import-channels'
import {
  IMPORT_MESSAGE_CODES,
  IMPORT_STATUS,
  IMPORT_STATUS_CODES,
  importingItemStatus,
  onenoteDownloadingAttachmentStatus
} from '@memry/importers/messages'
import type { NoteCreateInput } from '../../vault/notes-crud'
import type { AttachmentResult, SaveAttachmentOptions } from '../../vault/attachments'
import type * as IdModule from '../../lib/id'
import type * as AttachmentsModule from '../../vault/attachments'
import type * as FsPromises from 'fs/promises'
import type * as NotesCrudModule from '../../vault/notes-crud'
import type * as JournalModule from '../../vault/journal'
import type * as VaultStatusModule from '../../vault/status'
import type { Importer, ImportContext, ImportInput, ImportSummary } from '../types'
import { createImportContext } from '../import-context'
import { attachmentMarkdown } from '../_shared/attachment-markdown'
import { bearImporter } from '../bear/bear-importer'
import { markdownImporter } from '../markdown/markdown-importer'
import { csvImporter } from '../csv/csv-importer'
import { googleKeepImporter } from '../google-keep/google-keep-importer'
import { roamImporter } from '../roam/roam-importer'
import { notePlanImporter, runNotePlanImport } from '../noteplan/noteplan-importer'
import type { NotePlanTaskDeps } from '../noteplan/noteplan-importer'
import { raindropImporter, runRaindropImport } from '../raindrop/raindrop-importer'
import type { ApplyDeps as RaindropDeps } from '../raindrop/raindrop-importer'
import {
  applyTodoistImport,
  buildTodoistPreview,
  todoistImporter
} from '../todoist/todoist-importer'
import type { ImportTasksDomain } from '../todoist/todoist-importer'
import { htmlImporter } from '../html/html-importer'
import { evernoteImporter } from '../evernote/evernote-importer'
import { appleJournalImporter } from '../apple-journal/apple-journal-importer'
import { notionImporter } from '../notion/notion-importer'
import {
  buildTickTickPreview,
  runTickTickImport,
  ticktickImporter
} from '../ticktick/ticktick-importer'
import type { ApplyDeps as TickTickDeps } from '../ticktick/apply-plan'
import { appleNotesImporter } from '../apple-notes/apple-notes-importer'
import { APPLE_NOTES_PASSWORD, writeAppleNotesLibrary } from './apple-notes-library'
import { onenoteImporter, runOneNoteImportWithDeps } from '../onenote/onenote-importer'
import type { GraphFetch } from '../onenote/onenote-graph'

interface StoredJournal {
  content: string
  tags: string[]
  properties: Record<string, unknown>
}

const rec = vi.hoisted(() => ({
  timeline: [] as unknown[],
  noteCounter: 0,
  taskCounter: 0,
  projectCounter: 0,
  journals: {} as Record<string, StoredJournal>,
  /** Each saved file's result by the MD5 of its bytes, which is an Evernote resource's hash. */
  savedByMd5: new Map<string, AttachmentResult>(),
  /** The open vault's path while a OneNote case runs: its import record lives there. */
  vaultPath: undefined as string | undefined
}))

vi.mock('../../vault/status', async (importOriginal) => {
  const actual = await importOriginal<typeof VaultStatusModule>()
  return {
    ...actual,
    getStatus: () =>
      rec.vaultPath ? { ...actual.getStatus(), path: rec.vaultPath } : actual.getStatus()
  }
})

vi.mock('../../lib/window-broadcast', () => ({
  broadcastToAllWindows: (_channel: string, payload: unknown) => {
    rec.timeline.push({ op: 'progress', ...JSON.parse(JSON.stringify(payload)) })
  }
}))

vi.mock('../../lib/id', async (importOriginal) => ({
  ...(await importOriginal<typeof IdModule>()),
  generateNoteId: () => `note-${++rec.noteCounter}`
}))

vi.mock('../_shared/imported-note', () => ({
  createImportedNote: async (input: NoteCreateInput) => {
    rec.timeline.push({ op: 'createNote', input })
    return {}
  }
}))

// NotePlan creates its notes without `createImportedNote`'s checklist step.
vi.mock('../../vault/notes-crud', async (importOriginal) => ({
  ...(await importOriginal<typeof NotesCrudModule>()),
  createNote: async (input: NoteCreateInput) => {
    rec.timeline.push({ op: 'createNoteAsWritten', input })
    return {}
  }
}))

vi.mock('../../journal/create-entry', () => ({
  resolveJournalEntryId: (date: string) => `j${date}`,
  createJournalEntry: async (input: {
    date: string
    content: string
    tags?: string[]
    properties?: Record<string, unknown>
  }) => {
    rec.timeline.push({
      op: 'createJournalEntry',
      date: input.date,
      tags: input.tags ?? [],
      properties: input.properties
        ? Object.entries(input.properties).map(([key, value]) => [key, tagValue(value)])
        : null,
      content: input.content
    })
    return {}
  }
}))

vi.mock('../../vault/journal', async (importOriginal) => ({
  ...(await importOriginal<typeof JournalModule>()),
  readJournalEntry: async (date: string) => rec.journals[date] ?? null
}))

vi.mock('../../vault/attachments', async (importOriginal) => {
  const actual = await importOriginal<typeof AttachmentsModule>()
  return {
    ...actual,
    saveAttachment: async (
      noteId: string,
      data: Buffer,
      name: string,
      options?: SaveAttachmentOptions
    ) => {
      const extra = options?.extraAllowedExtensions ?? []
      if (!actual.isAllowedFileType(name) && !extra.includes(actual.getFileExtension(name))) {
        rec.timeline.push({ op: 'saveAttachment', noteId, name, refused: true })
        return {
          success: false,
          error: `unsupported attachment type .${actual.getFileExtension(name)}`
        }
      }
      const sha256 = createHash('sha256').update(data).digest('hex')
      rec.timeline.push({ op: 'saveAttachment', noteId, name, size: data.length, sha256 })
      const result = {
        success: true,
        path: `attachments/${noteId}/${name}`,
        name,
        size: data.length,
        mimeType: actual.getMimeType(name),
        type: actual.getFileType(name)
      }
      rec.savedByMd5.set(createHash('md5').update(data).digest('hex'), result)
      return result
    }
  }
})

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const readdir = async (...args: Parameters<typeof actual.readdir>) => {
    const entries = (await actual.readdir(...args)) as unknown as (string | { name: string })[]
    const name = (entry: string | { name: string }) =>
      typeof entry === 'string' ? entry : entry.name
    return entries.toSorted((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0))
  }
  return { ...actual, readdir, default: { ...actual, readdir } }
})

const VECTORS = path.resolve(
  __dirname,
  '../../../../../../packages/contracts/test-vectors/importers'
)
/** Every input file's modification time, so `modified` is the same on every machine. */
const FIXED_TIME = new Date('2026-01-14T12:00:00.000Z')
/** Todoist's clock for relative dates: noon of 2026-01-14 in the machine's own time zone. */
const TODOIST_NOW = new Date(2026, 0, 14, 12)
/** TickTick's clock: the plan's `now` and `applyPlan`'s `Date.now()` for past reminders. */
const TICKTICK_NOW = '2026-06-15T00:00:00.000Z'

interface VectorCase {
  name: string
  /** Picked paths, relative to the source's `input/` folder. */
  sources: string[]
  preview?: boolean
  /** NotePlan and TickTick: the Inbox project's id, `null` for none. Default `inbox`. */
  inboxProjectId?: string | null
  /** NotePlan: the `tasks.nestedSubtasks` setting. Default true. */
  nestedSubtasks?: boolean
  /** NotePlan: the journal entries `readJournalEntry` finds, by date. */
  journals?: Record<string, StoredJournal>
  /** Record `created` as written: it comes from the source, not from the file's birth time. */
  exactCreated?: boolean
  /** The process time zone the case runs in (`new Date(text)` reads a zone-less time in it). */
  timeZone?: string
  /** `ImportInput.options`: the Apple Notes dialog's folder pick and Notes password. */
  options?: Record<string, unknown>
  /** OneNote: the vault's import record before the run (`importedPageIds`, version 1). */
  importState?: Record<string, string>
}

/** A response of a OneNote Graph fixture, keyed by request path and query. */
interface GraphRoute {
  status?: number
  json?: unknown
  text?: string
  /** A file next to the fixture, sent as is. */
  file?: string
}

/**
 * Microsoft Graph served from the fixture file `fixture`. Each request is recorded, so the
 * Rust importer must ask for the same things in the same order.
 */
function graphFixture(fixture: string): GraphFetch {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the committed fixture's shape
  const routes = JSON.parse(fs.readFileSync(fixture, 'utf8')) as Record<string, GraphRoute>
  return async (url) => {
    const { pathname, search } = new URL(url)
    const target = pathname + search
    rec.timeline.push({ op: 'graph', target })
    const route = routes[target]
    if (!route) return new Response('not in the fixture', { status: 404 })
    const body =
      route.file === undefined
        ? (route.text ?? JSON.stringify(route.json))
        : fs.readFileSync(path.join(path.dirname(fixture), route.file))
    return new Response(body, { status: route.status ?? 200 })
  }
}

/**
 * `onenoteImporter.run` signed in, against the Graph fixture the case picks, in a temp vault
 * that holds the case's import record. The pages the record holds afterwards are recorded.
 */
async function runOneNoteCase(input: ImportInput, ctx: ImportContext, c: VectorCase) {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-import-vectors-vault-'))
  const record = path.join(vault, '.memry', 'import', 'onenote.json')
  rec.vaultPath = vault
  try {
    if (c.importState) {
      fs.mkdirSync(path.dirname(record), { recursive: true })
      fs.writeFileSync(record, JSON.stringify({ version: 1, importedPageIds: c.importState }))
    }
    await runOneNoteImportWithDeps(input, ctx, {
      clientId: 'vector',
      getAccessToken: async () => 'token',
      fetch: graphFixture(input.sourcePaths[0])
    })
    const state: { importedPageIds: Record<string, string> } = fs.existsSync(record)
      ? JSON.parse(fs.readFileSync(record, 'utf8'))
      : { importedPageIds: {} }
    rec.timeline.push({
      op: 'importState',
      importedPageIds: Object.keys(state.importedPageIds).toSorted()
    })
  } finally {
    rec.vaultPath = undefined
    fs.rmSync(vault, { recursive: true, force: true })
  }
}

/** NotePlan's task side, recorded: ids come from a counter. */
const recordingTaskDeps = (c: VectorCase): NotePlanTaskDeps => ({
  async createTask(a) {
    rec.timeline.push({ op: 'createTask', ...a })
    return { success: true, task: { id: `task-${++rec.taskCounter}` } }
  },
  async completeTask(a) {
    rec.timeline.push({
      op: 'completeTask',
      id: a.id,
      completedAt: a.completedAt ?? null,
      recordOnly: a.recordOnly ?? false
    })
    return {}
  },
  async archiveTask(id) {
    rec.timeline.push({ op: 'archiveTask', id })
    return {}
  },
  getInboxProjectId: () =>
    c.inboxProjectId === undefined ? 'inbox' : (c.inboxProjectId ?? undefined),
  nestedSubtasks: () => c.nestedSubtasks ?? true
})

/** Raindrop's `saveBookmark`, recorded. */
const recordingBookmarks: RaindropDeps = {
  saveBookmark(item) {
    rec.timeline.push({ op: 'saveBookmark', ...item })
  }
}

/** Todoist's tasks domain, recorded: ids come from counters. */
const recordingProjects: ImportTasksDomain = {
  async createProject(input) {
    rec.timeline.push({ op: 'createProject', ...input })
    return { project: { id: `project-${++rec.projectCounter}` } }
  },
  async createTask(input) {
    rec.timeline.push({ op: 'createTask', ...input })
    return { task: { id: `task-${++rec.taskCounter}` } }
  }
}

/** The statuses `getStatusesByProject` returns for the Inbox. */
const INBOX_STATUSES = [
  { id: 'inbox-todo', isDefault: true, isDone: false },
  { id: 'inbox-ip', isDefault: false, isDone: false },
  { id: 'inbox-done', isDefault: false, isDone: true }
]

/** TickTick's apply deps, recorded: a created project's statuses are `<project>-st-<i>`. */
const recordingTickTickDeps = (c: VectorCase): TickTickDeps => {
  const statuses = new Map<string, typeof INBOX_STATUSES>([['inbox', INBOX_STATUSES]])
  return {
    async createProject(a) {
      rec.timeline.push({ op: 'createProject', ...a })
      const id = `project-${++rec.projectCounter}`
      statuses.set(
        id,
        a.statuses.map((s, i) => ({
          id: `${id}-st-${i}`,
          isDefault: i === 0,
          isDone: s.type === 'done'
        }))
      )
      return { success: true, project: { id } }
    },
    async createTask(a) {
      rec.timeline.push({ op: 'createTask', ...a })
      return { success: true, task: { id: `task-${++rec.taskCounter}` } }
    },
    async completeTask(a) {
      rec.timeline.push({
        op: 'completeTask',
        id: a.id,
        completedAt: a.completedAt ?? null,
        recordOnly: a.recordOnly ?? false
      })
      return {}
    },
    async archiveTask(id) {
      rec.timeline.push({ op: 'archiveTask', id })
      return {}
    },
    getInboxProjectId: () =>
      c.inboxProjectId === undefined ? 'inbox' : (c.inboxProjectId ?? undefined),
    getStatusesByProject: (id) => statuses.get(id) ?? [],
    createReminder(a) {
      rec.timeline.push({ op: 'createReminder', targetId: a.targetId, remindAt: a.remindAt })
    }
  }
}

type Preview = NonNullable<Importer['preview']>

/**
 * An Electron bug the Rust importer fixes, listed in #3549's Departures: it rewrites the body
 * the TypeScript importer wrote, so the vector holds the fixed output.
 */
type Departure = (content: string) => string

/** Note bodies each departure changed, so a fix that stops matching fails the test. */
const departureHits = new Map<Departure, number>()

/**
 * Evernote: a non-image attachment's placeholder `[[attachment]](memry-enex:H)` has brackets in
 * its label, so neither the rewrite nor the strip regex matched it and the note kept the internal
 * link. Fixed, it becomes the saved file's block, or nothing.
 */
const enexAttachmentLink: Departure = (content) =>
  content.replace(/\[\[attachment\]\]\(memry-enex:([^)]*)\)/g, (_match, hash: string) => {
    const saved = rec.savedByMd5.get(hash)
    return (saved && attachmentMarkdown(saved)) ?? ''
  })

const SOURCES: {
  source: string
  importer: Importer
  /** Runs one case; the importer's own `run` when absent. */
  run?: (input: ImportInput, ctx: ImportContext, c: VectorCase) => Promise<unknown>
  /** Previews one case; the importer's own `preview` when absent. */
  preview?: Preview
  cases: VectorCase[]
  departures?: Departure[]
  /** Writes the source's `input/` folder under `MEMRY_WRITE_VECTORS=1`. */
  build?: (input: string) => void
}[] = [
  {
    source: 'bear',
    importer: bearImporter,
    cases: [
      { name: 'backup', sources: ['export.bear2bk'] },
      { name: 'two-zips', sources: ['export.bear2bk', 'more.zip'] }
    ]
  },
  {
    source: 'markdown',
    importer: markdownImporter,
    cases: [
      { name: 'sample', sources: ['sample'] },
      { name: 'wiki-embeds', sources: ['wiki-embeds'] },
      { name: 'nested-assets', sources: ['nested-assets'] },
      { name: 'single-file', sources: ['sample/root-note.md'] },
      { name: 'edge', sources: ['edge'] },
      { name: 'mixed-picks', sources: ['edge/crlf.md', 'edge/ignored.txt', 'wiki-embeds'] }
    ]
  },
  {
    source: 'csv',
    importer: csvImporter,
    cases: [
      { name: 'sample', sources: ['sample.csv'], preview: true },
      {
        name: 'many',
        sources: ['edge.csv', 'crlf.csv', 'empty.csv', 'keys.csv'],
        preview: true
      }
    ]
  },
  {
    source: 'google-keep',
    importer: googleKeepImporter,
    cases: [
      { name: 'takeout', sources: ['Takeout.zip'] },
      {
        name: 'loose',
        sources: ['loose/Loose note.json', 'loose/bad.json', 'loose/readme.txt', 'loose/array.json']
      },
      { name: 'mixed', sources: ['loose/Loose note.json', 'Takeout.zip'] }
    ]
  },
  {
    source: 'noteplan',
    importer: notePlanImporter,
    run: (input, ctx, c) => runNotePlanImport(input, ctx, recordingTaskDeps(c)),
    cases: [
      { name: 'sample', sources: ['sample'] },
      {
        name: 'edge',
        sources: ['edge'],
        journals: {
          '2026-01-01': {
            content: '  My own words\n',
            tags: ['mine', 'daily'],
            properties: { weather: 'sun', mood: 'calm' }
          }
        }
      },
      { name: 'flat-subtasks', sources: ['bare'], nestedSubtasks: false },
      { name: 'no-inbox', sources: ['bare', 'sample/Notes'], inboxProjectId: null }
    ]
  },
  {
    source: 'raindrop',
    importer: raindropImporter,
    // `raindropImporter.run` with the recording deps, and `<now>` as the run's clock: the Rust
    // sink fills in the import time where the plan falls back to it.
    run: async (input, ctx) => {
      ctx.setPhase('importing')
      ctx.status(IMPORT_STATUS.raindropImporting)
      await runRaindropImport(input.sourcePaths, recordingBookmarks, ctx, '<now>')
    },
    cases: [
      { name: 'export', sources: ['export.csv'] },
      { name: 'many', sources: ['edge.csv', 'bad-header.csv', 'empty.csv', 'clean.csv'] },
      { name: 'preview', sources: ['clean.csv', 'bad-header.csv', 'empty.csv'], preview: true }
    ]
  },
  {
    source: 'todoist',
    importer: todoistImporter,
    // `todoistImporter.run` and its preview with the recording domain and a fixed clock.
    run: async (input, ctx) => {
      ctx.setPhase('importing')
      ctx.status(IMPORT_STATUS.todoistImporting)
      await applyTodoistImport(input.sourcePaths, recordingProjects, ctx, TODOIST_NOW)
    },
    preview: (input, signal) => buildTodoistPreview(input.sourcePaths, TODOIST_NOW, signal),
    cases: [
      { name: 'export', sources: ['Personal.csv'], preview: true },
      {
        name: 'many',
        sources: ['edge.csv', 'not-todoist.csv', 'empty.csv', 'Shout.CSV'],
        preview: true
      }
    ]
  },
  {
    source: 'ticktick',
    importer: ticktickImporter,
    // `ticktickImporter.run` and its preview with the recording deps, on a fixed clock.
    run: async (input, ctx, c) => {
      ctx.setPhase('importing')
      ctx.status(IMPORT_STATUS.ticktickImporting)
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(TICKTICK_NOW) })
      try {
        await runTickTickImport(input.sourcePaths, recordingTickTickDeps(c), ctx, TICKTICK_NOW)
      } finally {
        vi.useRealTimers()
      }
    },
    preview: (input, signal) => buildTickTickPreview(input.sourcePaths, TICKTICK_NOW, signal),
    // A time without a zone is read in the machine's zone: one with daylight saving.
    cases: [
      { name: 'backup', sources: ['TickTick.csv'], preview: true, timeZone: 'America/New_York' },
      {
        name: 'many',
        sources: ['bad.csv', 'empty.csv', 'header-only.csv', 'second.csv', 'TickTick.csv'],
        preview: true,
        timeZone: 'America/New_York'
      },
      {
        name: 'no-inbox',
        sources: ['TickTick.csv'],
        inboxProjectId: null,
        timeZone: 'America/New_York'
      }
    ]
  },
  {
    source: 'apple-notes',
    importer: appleNotesImporter,
    build: (input) => writeAppleNotesLibrary(path.join(input, 'group.com.apple.notes')),
    // The importer's macOS guard reads `process.platform`; the Rust case runs on macOS only.
    run: async (input, ctx) => {
      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      try {
        await appleNotesImporter.run(input, ctx)
      } finally {
        platform.mockRestore()
      }
    },
    cases: [
      { name: 'library', sources: ['group.com.apple.notes'], exactCreated: true },
      {
        name: 'picked',
        sources: ['group.com.apple.notes'],
        exactCreated: true,
        options: { folderIds: ['FOLDER-CLIENTS', 'FOLDER-HOME', 7], includeUnfiledNotes: true }
      },
      {
        name: 'unfiled-only',
        sources: ['group.com.apple.notes'],
        exactCreated: true,
        options: { folderIds: 'FOLDER-WORK', includeUnfiledNotes: true }
      },
      {
        name: 'unlocked',
        sources: ['group.com.apple.notes/NoteStore.sqlite'],
        exactCreated: true,
        options: { folderIds: ['FOLDER-WORK'], notesPassword: APPLE_NOTES_PASSWORD }
      },
      {
        name: 'wrong-password',
        sources: ['group.com.apple.notes'],
        exactCreated: true,
        options: { folderIds: ['FOLDER-WORK'], notesPassword: 'not it' }
      }
    ]
  },
  {
    source: 'roam',
    importer: roamImporter,
    cases: [
      { name: 'graph', sources: ['graph.json'] },
      { name: 'two-files', sources: ['not-pages.json', 'graph.json', 'edge.json'] }
    ]
  },
  {
    source: 'html',
    importer: htmlImporter,
    cases: [
      { name: 'sample', sources: ['site/page-one.html', 'site/page-two.htm', 'site/notes.txt'] },
      { name: 'empty-body', sources: ['site/empty.html'] }
    ]
  },
  {
    source: 'evernote',
    importer: evernoteImporter,
    departures: [enexAttachmentLink],
    cases: [
      {
        name: 'sample',
        sources: ['My   Notebook .enex', '.enex', 'empty.enex', 'bad-date.enex'],
        exactCreated: true
      }
    ]
  },
  {
    source: 'apple-journal',
    importer: appleJournalImporter,
    cases: [
      {
        name: 'sample',
        sources: ['entry-1.html', 'index.html', 'entry-2.html', 'no-date.html'],
        exactCreated: true
      }
    ]
  },
  {
    source: 'notion',
    importer: notionImporter,
    // A Notion page's times are zone-less text (`@January 1, 2024 10:00 AM`), read in the
    // machine's zone: a zone with daylight saving, a fold included.
    cases: [
      { name: 'export', sources: ['Export.zip'], exactCreated: true, timeZone: 'America/New_York' },
      {
        name: 'two-zips',
        sources: ['Export.zip', 'More.zip'],
        exactCreated: true,
        timeZone: 'America/New_York'
      },
      {
        name: 'electron-fixture',
        sources: ['electron-fixture.zip'],
        exactCreated: true,
        timeZone: 'America/New_York'
      }
    ]
  },
  {
    source: 'onenote',
    importer: onenoteImporter,
    // The picked path is the Graph fixture; the importer itself reads no file.
    run: runOneNoteCase,
    cases: [
      { name: 'everything', sources: ['graph.json'], exactCreated: true },
      {
        name: 'picked-with-incompatible',
        sources: ['graph.json'],
        exactCreated: true,
        options: { sectionIds: ['s-plans', 's-2023', 7], includeIncompatibleAttachments: true }
      },
      {
        name: 'previously-imported',
        sources: ['graph.json'],
        exactCreated: true,
        options: { sectionIds: ['s-plans'] },
        importState: {
          'p-notes': '2025-03-07T08:00:00.000Z',
          'p-elsewhere': '2025-01-01T00:00:00.000Z'
        }
      },
      {
        name: 'reimport',
        sources: ['graph.json'],
        exactCreated: true,
        options: { sectionIds: ['s-plans'], skipPreviouslyImported: false },
        importState: { 'p-notes': '2025-03-07T08:00:00.000Z' }
      },
      { name: 'five-failures', sources: ['failing.json'], exactCreated: true }
    ]
  }
]

/** A frontmatter value as JSON, with the types JSON lacks tagged. */
function tagValue(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() }
  if (value instanceof Uint8Array) return { $binary: Buffer.from(value).toString('base64') }
  if (Array.isArray(value)) return value.map(tagValue)
  if (typeof value === 'number' && !Number.isFinite(value)) return { $number: String(value) }
  if (value !== null && typeof value === 'object') {
    return { $map: Object.entries(value).map(([key, inner]) => [key, tagValue(inner)]) }
  }
  return value
}

function noteRecord(
  input: NoteCreateInput,
  exactCreated: boolean,
  departures: Departure[]
): unknown {
  return {
    op: 'createNote',
    id: input.id ?? null,
    title: input.title,
    folder: input.folder ?? null,
    tags: input.tags ?? [],
    properties: Object.entries(input.properties ?? {}).map(([key, value]) => [
      key,
      tagValue(value)
    ]),
    // The birth time cannot be set on a copied file; only its presence is compared.
    created: input.created ? (exactCreated ? input.created : '<birthtime>') : null,
    modified: input.modified ?? null,
    content: departures.reduce((content, fix) => {
      const fixed = fix(content)
      if (fixed !== content) departureHits.set(fix, (departureHits.get(fix) ?? 0) + 1)
      return fixed
    }, input.content ?? '')
  }
}

function setTimes(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) setTimes(full)
    else fs.utimesSync(full, FIXED_TIME, FIXED_TIME)
  }
}

async function runCase(
  inputDir: string,
  importer: Importer,
  c: VectorCase,
  departures: Departure[],
  run?: (input: ImportInput, ctx: ImportContext, c: VectorCase) => Promise<unknown>,
  previewCase: Preview | undefined = importer.preview
): Promise<unknown> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-import-vectors-'))
  try {
    fs.cpSync(inputDir, work, { recursive: true })
    setTimes(work)
    const unroot = (text: string): string =>
      text
        .split(fs.realpathSync(work))
        .join('<input>')
        .split(work)
        .join('<input>')
        .replace(/\\/g, '/')

    rec.timeline = []
    rec.noteCounter = 0
    rec.savedByMd5.clear()
    rec.taskCounter = 0
    rec.projectCounter = 0
    rec.journals = c.journals ?? {}
    const controller = new AbortController()
    const input: ImportInput = {
      sourcePaths: c.sources.map((s) => path.join(work, s)),
      ...(c.options ? { options: c.options } : {})
    }
    const ctx = createImportContext('vector', controller.signal)
    const previousZone = process.env.TZ
    if (c.timeZone) process.env.TZ = c.timeZone
    let preview: unknown
    try {
      preview = c.preview ? await previewCase?.(input, controller.signal) : undefined
      await (run ? run(input, ctx, c) : importer.run(input, ctx))
    } finally {
      if (previousZone === undefined) delete process.env.TZ
      else process.env.TZ = previousZone
    }
    // A failed item names the picked file; a `done` snapshot an importer emits carries it too.
    const unrootSummary = (summary: ImportSummary): ImportSummary => ({
      ...summary,
      failed: summary.failed.map(({ item, error }) => ({ item: unroot(item), error }))
    })
    return {
      ...c,
      ...(preview ? { preview } : {}),
      timeline: rec.timeline.map((entry) => {
        const e = entry as { op: string; input?: NoteCreateInput; summary?: ImportSummary }
        const exactCreated = c.exactCreated ?? false
        if (e.op === 'createNote' && e.input) return noteRecord(e.input, exactCreated, departures)
        if (e.op === 'createNoteAsWritten' && e.input) {
          return {
            ...(noteRecord(e.input, exactCreated, departures) as object),
            op: 'createNoteAsWritten'
          }
        }
        return e.summary ? { ...e, summary: unrootSummary(e.summary) } : entry
      }),
      summary: unrootSummary(ctx.toSummary())
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/** The file's expected text; written first under `MEMRY_WRITE_VECTORS=1`. */
function vectorText(file: string, value: unknown): string {
  const text = `${JSON.stringify(value, null, 2)}\n`
  if (process.env.MEMRY_WRITE_VECTORS === '1') fs.writeFileSync(file, text)
  return text
}

const STALE = 'stale vector file: run with MEMRY_WRITE_VECTORS=1'

describe('importer vectors', () => {
  it('messages.json holds the message codes and status lines', () => {
    const file = path.join(VECTORS, 'messages.json')
    const text = vectorText(file, {
      codes: IMPORT_MESSAGE_CODES,
      statusCodes: IMPORT_STATUS_CODES,
      status: Object.entries(IMPORT_STATUS).map(([key, line]) => [key, line.code, line.message]),
      importingItem: importingItemStatus('T'),
      onenoteDownloadingAttachment: onenoteDownloadingAttachmentStatus('N'),
      maxSkippedReasonGroups: MAX_SKIPPED_REASON_GROUPS
    })
    expect(fs.readFileSync(file, 'utf8'), STALE).toBe(text)
  })

  for (const { source, importer, run, preview, cases, departures = [], build } of SOURCES) {
    it(`${source}/expected.json matches the TypeScript importer`, async () => {
      const inputDir = path.join(VECTORS, source, 'input')
      if (build && process.env.MEMRY_WRITE_VECTORS === '1') build(inputDir)
      const record = async (dir: string): Promise<unknown[]> => {
        const recorded: unknown[] = []
        for (const c of cases)
          recorded.push(
            await runCase(dir, importer, c, departures, run, preview ?? importer.preview)
          )
        return recorded
      }
      const recorded = await record(inputDir)
      const file = path.join(VECTORS, source, 'expected.json')
      const text = vectorText(file, { source, cases: recorded })
      expect(fs.readFileSync(file, 'utf8'), STALE).toBe(text)
      // A built input is compared by what the importer reads from it, not byte for byte: gzip
      // output differs between zlib builds.
      const rebuilt = async (write: (input: string) => void): Promise<unknown[]> => {
        const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-import-vectors-input-'))
        try {
          write(fresh)
          return await record(fresh)
        } finally {
          fs.rmSync(fresh, { recursive: true, force: true })
        }
      }
      expect(
        build ? await rebuilt(build) : recorded,
        `${source} input differs from its builder: run with MEMRY_WRITE_VECTORS=1`
      ).toEqual(recorded)
      for (const fix of departures) {
        expect(departureHits.get(fix) ?? 0, `${fix.name} changed no note`).toBeGreaterThan(0)
      }
    })
  }
})
