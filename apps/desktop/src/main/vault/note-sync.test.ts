import { describe, it, expect, vi } from 'vitest'
import { createMockDb } from '@tests/utils/type-safe-mocks'

vi.mock('@main/database/queries/notes', () => ({
  extractDateFromPath: vi.fn(() => null),
  getNoteCacheByPath: vi.fn(() => undefined)
}))

vi.mock('../database', () => ({
  getDatabase: vi.fn(() => createMockDb())
}))

vi.mock('@memry/domain-notes', () => ({
  saveCanonicalNote: vi.fn(),
  saveCanonicalPropertyDefinition: vi.fn(),
  deleteCanonicalNote: vi.fn()
}))

vi.mock('../projections', () => ({
  publishProjectionEvent: vi.fn()
}))

import {
  extractNoteMetadata,
  isRemoteApplySpelling,
  syncNoteToCache,
  type NoteSyncInput
} from './note-sync'
import { publishProjectionEvent } from '../projections'
import { saveCanonicalNote } from '@memry/domain-notes'
import type { NoteFrontmatter } from './frontmatter'
import { parseNote } from './frontmatter'

const FIXED_ISO = '2026-01-15T12:00:00.000Z'

function buildInput(overrides: Partial<NoteSyncInput> = {}): NoteSyncInput {
  // Memry-written files carry user keys only — no id/created/modified
  const frontmatter: NoteFrontmatter = {
    tags: [],
    ...overrides.frontmatter
  }

  return {
    id: overrides.id ?? 'abc123def456',
    path: overrides.path ?? 'notes/test.md',
    fileContent: overrides.fileContent ?? '---\n---\n' + (overrides.parsedContent ?? ''),
    parsedContent: overrides.parsedContent ?? '',
    frontmatter,
    title: overrides.title ?? 'test',
    createdAt: overrides.createdAt ?? FIXED_ISO,
    modifiedAt: overrides.modifiedAt ?? FIXED_ISO
  }
}

describe('extractNoteMetadata', () => {
  describe('tag merging (frontmatter + inline)', () => {
    it('returns frontmatter-only tags when no inline tags exist', () => {
      // #given
      const input = buildInput({
        frontmatter: {
          id: 'abc123def456',
          created: FIXED_ISO,
          modified: FIXED_ISO,
          tags: ['work', 'personal']
        },
        parsedContent: 'No tags here'
      })

      // #when
      const result = extractNoteMetadata(input)

      // #then
      expect(result.tags).toEqual(['work', 'personal'])
    })

    it('returns inline-only tags when frontmatter has no tags', () => {
      // #given
      const input = buildInput({
        parsedContent: 'Hello #world and #typescript'
      })

      // #when
      const result = extractNoteMetadata(input)

      // #then
      expect(result.tags).toEqual(['world', 'typescript'])
    })

    it('merges frontmatter and inline tags without duplicates', () => {
      // #given
      const input = buildInput({
        frontmatter: {
          id: 'abc123def456',
          created: FIXED_ISO,
          modified: FIXED_ISO,
          tags: ['work', 'coding']
        },
        parsedContent: 'Some #coding notes with #react'
      })

      // #when
      const result = extractNoteMetadata(input)

      // #then
      expect(result.tags).toContain('work')
      expect(result.tags).toContain('coding')
      expect(result.tags).toContain('react')
      expect(result.tags.filter((t) => t === 'coding')).toHaveLength(1)
    })

    it('returns empty array when no tags anywhere', () => {
      const input = buildInput({ parsedContent: 'Plain text with no tags' })
      expect(extractNoteMetadata(input).tags).toEqual([])
    })

    it('ignores inline tags inside code blocks', () => {
      const input = buildInput({
        parsedContent: '#real tag\n```\n#fake\n```'
      })

      expect(extractNoteMetadata(input).tags).toEqual(['real'])
    })

    it('preserves tag case from both sources', () => {
      const input = buildInput({
        frontmatter: {
          id: 'abc123def456',
          created: FIXED_ISO,
          modified: FIXED_ISO,
          tags: ['Work']
        },
        parsedContent: 'Also #URGENT'
      })

      expect(extractNoteMetadata(input).tags).toEqual(['Work', 'URGENT'])
    })

    it('deduplicates case-insensitive matches across sources', () => {
      const input = buildInput({
        frontmatter: {
          id: 'abc123def456',
          created: FIXED_ISO,
          modified: FIXED_ISO,
          tags: ['React']
        },
        parsedContent: 'Using #react in this note'
      })

      // Frontmatter spelling wins over inline
      expect(extractNoteMetadata(input).tags).toEqual(['React'])
    })
  })

  it('hashes the frontmatter the file parses to, not the caller object (#6675)', () => {
    // #given a file whose unquoted date parses to a Date, and a writer that
    // hands over the same key as a string
    const fileContent = '---\ndate: 2026-05-11\n---\n\nBody\n'
    const fromFile = buildInput({ fileContent, frontmatter: parseNote(fileContent).frontmatter })
    const fromCaller = buildInput({ fileContent, frontmatter: { date: '2026-05-11' } })

    // #then both hash what the file holds, so a body-only edit later matches
    expect(extractNoteMetadata(fromCaller).frontmatterHash).toBe(
      extractNoteMetadata(fromFile).frontmatterHash
    )
  })
})

describe('syncNoteToCache', () => {
  it('publishes the header tags apart from the inline ones', () => {
    const db = createMockDb()

    const input = buildInput({
      frontmatter: { tags: ['Work'] },
      parsedContent: 'Has #typescript inline and #work again'
    })

    syncNoteToCache(db, input, { isNew: true })

    expect(publishProjectionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'note.upserted',
        note: expect.objectContaining({
          noteId: 'abc123def456',
          tags: ['Work', 'typescript'],
          headerTags: ['Work']
        })
      })
    )
  })

  it.each([
    ['attachments/dune.jpg', 'attachments/dune.jpg'],
    ['wash:sage', 'wash:sage'],
    ['Hardback', null]
  ])('publishes cover %s as %s', (raw, expected) => {
    syncNoteToCache(createMockDb(), buildInput({ frontmatter: { cover: raw } }), { isNew: true })

    expect(publishProjectionEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ note: expect.objectContaining({ cover: expected }) })
    )
  })

  it('mirrors canonical note metadata into data.db', () => {
    const db = createMockDb()

    const input = buildInput({
      path: 'journal/2026-01-15.md',
      title: '2026-01-15',
      parsedContent: 'Daily note'
    })

    syncNoteToCache(db, input, { isNew: true })

    expect(saveCanonicalNote).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 'abc123def456',
        path: 'journal/2026-01-15.md',
        title: '2026-01-15',
        journalDate: null,
        localOnly: false,
        emoji: null,
        properties: {},
        createdAt: FIXED_ISO,
        modifiedAt: FIXED_ISO
      })
    )
  })

  it('forwards explicit iconColor and leaves omitted iconColor undefined so partial callers do not clear it', () => {
    vi.mocked(saveCanonicalNote).mockClear()
    vi.mocked(publishProjectionEvent).mockClear()

    syncNoteToCache(
      createMockDb(),
      { ...buildInput(), emoji: '🚀', iconColor: 'blue' },
      { isNew: false }
    )
    expect(saveCanonicalNote).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ emoji: '🚀', iconColor: 'blue' })
    )
    expect(publishProjectionEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ note: expect.objectContaining({ iconColor: 'blue' }) })
    )

    syncNoteToCache(createMockDb(), { ...buildInput(), emoji: '🚀' }, { isNew: false })
    expect(vi.mocked(saveCanonicalNote).mock.calls.at(-1)?.[1].iconColor).toBeUndefined()
    const lastEvent = vi.mocked(publishProjectionEvent).mock.calls.at(-1)?.[0] as
      | { note: { iconColor?: string | null } }
      | undefined
    expect(lastEvent?.note.iconColor).toBeUndefined()
  })

  it('publishes projection event with parsed content for search indexing', () => {
    const db = createMockDb()
    const input = buildInput({
      parsedContent: 'Has #typescript inline'
    })

    syncNoteToCache(db, input, { isNew: true })

    expect(publishProjectionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'note.upserted',
        note: expect.objectContaining({
          noteId: 'abc123def456',
          parsedContent: 'Has #typescript inline'
        })
      })
    )
  })
})

describe('isRemoteApplySpelling', () => {
  const claimed = {
    sharesFile: false,
    id: 'n1',
    path: 'SuperNotes/Ärzte.md'.normalize('NFC'),
    title: 'Ärzte',
    createdAt: FIXED_ISO,
    modifiedAt: FIXED_ISO,
    fileSize: 1,
    emoji: null,
    iconColor: null,
    localOnly: false
  }

  it('reads a file name the disk keeps decomposed as the row name', () => {
    expect(isRemoteApplySpelling(claimed, 'Supernotes/Ärzte.md'.normalize('NFD'))).toBe(true)
  })

  it('reads a file name that changed case as a rename', () => {
    expect(isRemoteApplySpelling(claimed, 'Supernotes/ärzte.md')).toBe(false)
  })
})

describe('syncNoteToCache with a kept baseline', () => {
  it('publishes the baseline it is given instead of the hash of the bytes', () => {
    vi.mocked(publishProjectionEvent).mockClear()
    syncNoteToCache(
      createMockDb(),
      { ...buildInput({ fileContent: 'edited' }), contentHash: 'baseline-hash' },
      { isNew: false }
    )
    expect(vi.mocked(publishProjectionEvent).mock.calls[0]?.[0]).toMatchObject({
      note: { contentHash: 'baseline-hash' }
    })
  })
})
