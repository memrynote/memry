// Dumps what Electron's `folder-view:list-with-properties` handler
// (`apps/desktop/src/main/ipc/folder-view-handlers.ts`) returns for the folder view seed vault,
// as the golden `crates/memry-core` `folder_view_parity` compares with. The seed here and
// `seed` in `crates/memry-core/src/api/search/folder_view_parity_tests.rs` describe the same
// vault; change both together.
//
// Run from apps/desktop, with better-sqlite3 built for node:
//   bash scripts/ensure-native.sh node
//   pnpm exec tsx ../../scripts/dump-folder-view-fixture.ts           # writes the fixture
//   pnpm exec tsx ../../scripts/dump-folder-view-fixture.ts --check   # fails when it differs
import Module from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import type {
  ListWithPropertiesResponse,
  NoteWithProperties,
  ViewScope
} from '@memry/contracts/folder-view-api'
import { FolderViewChannels } from '@memry/contracts/ipc-channels'
import {
  createTestDataDb,
  createTestIndexDb,
  type TestDb
} from '../apps/desktop/tests/utils/test-db'

const OUT = resolve(__dirname, '../crates/memry-core/src/api/search/folder_view_parity.json')

/** Each listing the golden holds: whole folders, the vault root, a nested folder, tags. */
const LISTINGS: Array<{ scope: ViewScope; limit: number }> = [
  { scope: { kind: 'folder', path: 'Projects' }, limit: 500 },
  // Paged as the renderer pages (next offset = rows received): the folder's own note rides
  // on the last page only, and a page of exactly the remaining rows is the last.
  { scope: { kind: 'folder', path: 'Projects' }, limit: 2 },
  { scope: { kind: 'folder', path: 'Projects' }, limit: 4 },
  { scope: { kind: 'folder', path: 'Projects/2024' }, limit: 500 },
  { scope: { kind: 'folder', path: '' }, limit: 500 },
  { scope: { kind: 'tag', tag: 'work' }, limit: 500 },
  { scope: { kind: 'tag', tag: 'archive' }, limit: 500 },
  { scope: { kind: 'tag', tag: 'work', andTags: ['focus'] }, limit: 500 }
]

interface Note {
  id: string
  path: string
  title: string
  created: string
  modified: string
  emoji?: string
  cover?: string
  words?: number
  date?: string
  fileType?: string
  tags?: string[]
  /** name, type, `note_properties.value` text (null: no value) */
  properties?: Array<[string, string, string | null]>
}

/** Modified instants are distinct: the folder query orders by `modified_at` alone. */
const NOTES: Note[] = [
  {
    id: 'p-alpha',
    path: 'Projects/Alpha.md',
    title: 'Alpha',
    created: '2026-01-01T09:00:00.000Z',
    modified: '2026-02-01T10:00:00.000Z',
    emoji: '🚀',
    cover: 'attachments/alpha-cover.png',
    words: 120,
    tags: ['work', 'focus'],
    properties: [
      ['status', 'status', 'In Progress'],
      ['priority', 'number', '3'],
      ['done', 'checkbox', 'false'],
      ['due', 'date', '2026-03-01'],
      ['labels', 'multiselect', '["red","blue"]'],
      ['site', 'url', 'https://memrynote.com/docs'],
      ['stage', 'select', 'build'],
      ['summary', 'text', 'First of the folder']
    ]
  },
  {
    id: 'p-beta',
    path: 'Projects/Beta.md',
    title: 'Beta',
    created: '2025-12-01T08:00:00.000Z',
    modified: '2026-01-15T12:30:00.000Z',
    words: 7,
    tags: ['work'],
    properties: [
      ['priority', 'number', '1.5'],
      ['done', 'checkbox', 'true'],
      // Text that is no JSON list reads as a one-item list.
      ['labels', 'multiselect', 'solo'],
      // Values that do not fit their vault-wide type stay the text they are.
      ['rating', 'number', 'good'],
      ['due', 'date', '2026-13-40'],
      ['site', 'url', 'not a url'],
      ['related', 'relation', '["memry://note/p-deep"]'],
      ['notes', 'text', null]
    ]
  },
  {
    id: 'p-deep',
    path: 'Projects/2024/Deep.md',
    title: 'Deep',
    created: '2024-06-01T00:00:00.000Z',
    modified: '2025-01-01T00:00:00.000Z',
    words: 0,
    tags: ['archive/2024'],
    properties: [
      ['due', 'date', '2024-12-31T09:30:00.000Z'],
      ['priority', 'number', '-2'],
      ['labels', 'multiselect', '[]'],
      ['project', 'project', '["memry://project/p1"]']
    ]
  },
  {
    id: 'p-spec',
    path: 'Projects/Spec.pdf',
    title: 'Spec',
    created: '2026-01-20T00:00:00.000Z',
    modified: '2026-03-01T00:00:00.000Z',
    fileType: 'pdf'
  },
  // The folder's own note: beside the folder, listed after its last row.
  {
    id: 'p-own',
    path: 'Projects.md',
    title: 'Projects',
    created: '2025-11-01T00:00:00.000Z',
    modified: '2025-11-02T00:00:00.000Z',
    words: 3,
    tags: ['work'],
    properties: [
      ['status', 'status', 'Not started'],
      ['summary', 'text', 'The hub']
    ]
  },
  // Only shares the folder's prefix: no row of it.
  {
    id: 'p-old',
    path: 'Projects-old/Out.md',
    title: 'Out',
    created: '2025-10-01T00:00:00.000Z',
    modified: '2025-10-02T00:00:00.000Z',
    words: 1,
    tags: ['work']
  },
  {
    id: 'p-loose',
    path: 'Inbox/Loose.md',
    title: 'Loose',
    created: '2025-09-01T00:00:00.000Z',
    modified: '2025-09-02T00:00:00.000Z',
    words: 2,
    tags: ['focus']
  },
  // A journal day under the folder is no row of it.
  {
    id: 'j2026-01-05',
    path: 'Projects/2026-01-05.md',
    title: '2026-01-05',
    created: '2026-01-05T00:00:00.000Z',
    modified: '2026-01-05T08:00:00.000Z',
    date: '2026-01-05',
    words: 4
  }
]

function seed(index: TestDb): void {
  for (const note of NOTES) {
    index.run(sql`
      INSERT INTO note_cache (id, path, title, file_type, emoji, cover, content_hash, word_count,
        character_count, date, created_at, modified_at)
      VALUES (${note.id}, ${note.path}, ${note.title}, ${note.fileType ?? 'markdown'},
        ${note.emoji ?? null}, ${note.cover ?? null}, ${`hash-${note.id}`},
        ${note.fileType ? null : (note.words ?? 0)}, 100, ${note.date ?? null}, ${note.created},
        ${note.modified})
    `)
    for (const [position, tag] of (note.tags ?? []).entries()) {
      index.run(
        sql`INSERT INTO note_tags (note_id, tag, position) VALUES (${note.id}, ${tag}, ${position})`
      )
    }
    for (const [name, type, value] of note.properties ?? []) {
      index.run(sql`
        INSERT INTO note_properties (note_id, name, value, type)
        VALUES (${note.id}, ${name}, ${value}, ${type})
      `)
    }
  }
}

type Handler = (event: unknown, input: unknown) => Promise<unknown>

/** Node's CommonJS loader internals (`lib/internal/modules/cjs/loader.js`), absent from @types/node. */
interface CommonJsLoader {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown
  _resolveFilename: (request: string, parent: unknown) => string
}

function isLoader(value: unknown): value is CommonJsLoader {
  return (
    typeof value === 'function' &&
    '_load' in value &&
    typeof value._load === 'function' &&
    '_resolveFilename' in value &&
    typeof value._resolveFilename === 'function'
  )
}

/**
 * Registers the real handlers against `ipcMain` and database stubs, as the handler's vitest
 * does with `vi.mock`, and returns `list-with-properties`.
 */
async function listWithProperties(index: TestDb, data: TestDb): Promise<Handler> {
  const handlers = new Map<string, Handler>()
  const electron = {
    ipcMain: {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel)
    }
  }
  const database = resolve(__dirname, '../apps/desktop/src/main/database/index.ts')
  if (!isLoader(Module)) throw new Error('the CommonJS loader is not hookable')
  const loader = Module
  const load = loader._load
  loader._load = (request, parent, isMain) => {
    if (request === 'electron') return electron
    const real = load.call(loader, request, parent, isMain)
    if (request.endsWith('database') && loader._resolveFilename(request, parent) === database) {
      return Object.assign({}, real, { getIndexDatabase: () => index, getDatabase: () => data })
    }
    return real
  }
  // Loaded after the loader hook, so its imports meet the stubs.
  const { registerFolderViewHandlers } =
    await import('../apps/desktop/src/main/ipc/folder-view-handlers')
  registerFolderViewHandlers()
  const handler = handlers.get(FolderViewChannels.invoke.LIST_WITH_PROPERTIES)
  if (!handler) throw new Error('list-with-properties is not registered')
  return handler
}

interface Page {
  offset: number
  response: ListWithPropertiesResponse
}

const byId = (a: NoteWithProperties, b: NoteWithProperties): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0

/**
 * A row's tags carry no order (the tag reads have no ORDER BY). Neither do a tag's rows: its
 * query has none and the renderer sorts them; a folder's rows keep theirs (`modified_at`).
 */
function normalize(scope: ViewScope, response: ListWithPropertiesResponse) {
  const notes = response.notes.map((note) => ({ ...note, tags: note.tags.toSorted() }))
  return { ...response, notes: scope.kind === 'tag' ? notes.toSorted(byId) : notes }
}

async function main(): Promise<void> {
  const index = createTestIndexDb()
  const data = createTestDataDb()
  try {
    seed(index.db)
    const list = await listWithProperties(index.db, data.db)
    const listings = []
    for (const { scope, limit } of LISTINGS) {
      const pages: Page[] = []
      let offset = 0
      for (;;) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handler returns what its schema-validated body builds
        const response = (await list(null, { scope, limit, offset })) as ListWithPropertiesResponse
        pages.push({ offset, response: normalize(scope, response) })
        if (!response.hasMore) break
        offset += response.notes.length
      }
      listings.push({ scope, limit, pages })
    }
    const fixture = `${JSON.stringify({ listings }, null, 2)}\n`
    if (process.argv.includes('--check')) {
      // oxfmt rewraps the committed file, so the check compares values, not bytes.
      const committed: unknown = JSON.parse(readFileSync(OUT, 'utf8'))
      if (JSON.stringify(committed) !== JSON.stringify(JSON.parse(fixture))) {
        console.error(`${OUT} differs from what Electron returns; rerun without --check`)
        process.exitCode = 1
      }
    } else {
      writeFileSync(OUT, fixture)
    }
  } finally {
    index.close()
    data.close()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
