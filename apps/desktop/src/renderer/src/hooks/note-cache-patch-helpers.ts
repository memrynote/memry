import { foldTag } from '@memry/shared/tag-fold'
import type { NoteListItem } from '@/services/notes-service'

export interface NoteListQueryOptions {
  folder?: string
  tags?: string[]
  sortBy?: 'modified' | 'created' | 'title'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  fields?: 'full' | 'tree'
  includeJournals?: boolean
  hasUnsupportedFilter?: boolean
}

export const NOTES_LISTS_KEY = ['notes', 'list'] as const

const KNOWN_LIST_OPTION_KEYS = new Set([
  'folder',
  'tags',
  'sortBy',
  'sortOrder',
  'limit',
  'offset',
  'fields',
  'includeJournals'
])

/** Normalize separators and strip leading slashes from a vault-relative path. */
export function normalizeVaultPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\/+/, '')
}

/** Directory portion of a vault-relative path (empty string at root). */
export function parentFolderOf(path: string): string {
  const normalized = normalizeVaultPath(path)
  const slash = normalized.lastIndexOf('/')
  return slash >= 0 ? normalized.slice(0, slash) : ''
}

/** True when a vault-relative path lives under the journal folder. */
export function isJournalPath(path: string): boolean {
  const normalized = normalizeVaultPath(path)
  return normalized === 'journal' || normalized.startsWith('journal/')
}

export function parseNoteListOptions(raw: unknown): NoteListQueryOptions | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'object' || raw === null) return { hasUnsupportedFilter: true }
  let hasUnsupportedFilter = false
  for (const [key, value] of Object.entries(raw)) {
    if (!KNOWN_LIST_OPTION_KEYS.has(key) && value !== undefined) {
      hasUnsupportedFilter = true
      break
    }
  }
  const folder = 'folder' in raw && typeof raw.folder === 'string' ? raw.folder : undefined
  const tags =
    'tags' in raw && Array.isArray(raw.tags)
      ? raw.tags.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0)
      : undefined
  const rawSortBy = 'sortBy' in raw ? raw.sortBy : undefined
  let sortBy: 'modified' | 'created' | 'title' | undefined
  if (rawSortBy === 'modified' || rawSortBy === 'position') {
    sortBy = 'modified'
  } else if (rawSortBy === 'created' || rawSortBy === 'title') {
    sortBy = rawSortBy
  } else if (rawSortBy !== undefined) {
    hasUnsupportedFilter = true
  }
  const rawSortOrder = 'sortOrder' in raw ? raw.sortOrder : undefined
  const sortOrder = rawSortOrder === 'asc' || rawSortOrder === 'desc' ? rawSortOrder : undefined
  if (rawSortOrder !== undefined && sortOrder === undefined) {
    hasUnsupportedFilter = true
  }
  const limit = 'limit' in raw && typeof raw.limit === 'number' ? raw.limit : undefined
  const offset = 'offset' in raw && typeof raw.offset === 'number' ? raw.offset : undefined
  const rawFields = 'fields' in raw ? raw.fields : undefined
  const fields = rawFields === 'full' || rawFields === 'tree' ? rawFields : undefined
  const includeJournals =
    'includeJournals' in raw && typeof raw.includeJournals === 'boolean'
      ? raw.includeJournals
      : undefined
  return {
    folder,
    tags,
    sortBy,
    sortOrder,
    limit,
    offset,
    fields,
    includeJournals,
    ...(hasUnsupportedFilter ? { hasUnsupportedFilter: true } : {})
  }
}

/**
 * Lexicographic UTF-8 byte order, identical to SQLite `BINARY` collation across ASCII,
 * BMP, and supplementary Unicode (where UTF-16 `<` diverges for `U+E000..U+FFFF` vs `>= U+10000`).
 */
export function compareUtf8Binary(a: string, b: string): number {
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i) ?? 0
    const cb = b.codePointAt(j) ?? 0
    if (ca !== cb) return ca - cb
    i += ca > 0xffff ? 2 : 1
    j += cb > 0xffff ? 2 : 1
  }
  return a.length - b.length
}

export function compareTitle(a: NoteListItem, b: NoteListItem, desc: boolean): number {
  const cmp = compareUtf8Binary(a.title, b.title)
  if (cmp !== 0) return desc ? -cmp : cmp
  return compareUtf8Binary(a.id, b.id)
}

export function toValidDate(value: unknown, fallback: Date): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return fallback
}

/** Strict folder-prefix check matching Rust `note_list::list` (excludes paired `Work.md`). */
export function noteListFolderMatchesPath(folder: string, notePath: string): boolean {
  const scope = normalizeVaultPath(folder).replace(/\/+$/, '')
  const rel = normalizeVaultPath(notePath)
  if (scope === '') return !isJournalPath(rel)
  return rel.startsWith(`${scope}/`)
}

/** Exact folded tag equality matching Rust `note_list::list` (`tag_folded = ?`). */
export function matchesExactNoteListTags(
  noteTags: readonly string[] | undefined,
  requiredTags: readonly string[] | undefined
): boolean {
  if (!requiredTags || requiredTags.length === 0) return true
  if (!noteTags || noteTags.length === 0) return false
  const folded = new Set(noteTags.map((tag) => foldTag(tag)))
  return requiredTags.every((req) => folded.has(foldTag(req)))
}
