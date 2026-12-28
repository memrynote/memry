import type { QueryClient } from '@tanstack/react-query'
import type { Note, NoteListItem, NoteListResponse } from '@/services/notes-service'
import {
  NOTES_LISTS_KEY,
  compareTitle,
  compareUtf8Binary,
  isJournalPath,
  matchesExactNoteListTags,
  noteListFolderMatchesPath,
  parseNoteListOptions,
  toValidDate,
  type NoteListQueryOptions
} from './note-cache-patch-helpers'

export interface NoteUpdatePatchInput {
  id?: string
  changes?: Partial<Note> & { snippet?: string | null }
  source?: string
}

const EPOCH_DATE = new Date(0)

function parseStrictDate(value: unknown): Date | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? undefined : parsed
  }
  return undefined
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (Array.isArray(b)) return false
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    if (aKeys.length !== bKeys.length) return false
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false
      if (!deepEqual(a[key], b[key])) return false
    }
    return true
  }
  return false
}

function compareModified(a: NoteListItem, b: NoteListItem, asc: boolean): number {
  const aMs = toValidDate(a.modified, EPOCH_DATE).getTime()
  const bMs = toValidDate(b.modified, EPOCH_DATE).getTime()
  if (aMs !== bMs) return asc ? aMs - bMs : bMs - aMs
  return compareUtf8Binary(a.id, b.id)
}

function repositionNoteInSortedList(
  notes: readonly NoteListItem[],
  index: number,
  patched: NoteListItem,
  compare: (a: NoteListItem, b: NoteListItem) => number
): NoteListItem[] {
  const prevOk = index === 0 || compare(notes[index - 1], patched) <= 0
  const nextOk = index === notes.length - 1 || compare(patched, notes[index + 1]) <= 0
  if (prevOk && nextOk) {
    const next = notes.slice()
    next[index] = patched
    return next
  }
  let lo = !prevOk ? 0 : index + 1
  let hi = !prevOk ? index : notes.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (compare(notes[mid], patched) <= 0) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  const insertAt = lo > index ? lo - 1 : lo
  const next = notes.slice()
  if (insertAt < index) {
    next.copyWithin(insertAt + 1, insertAt, index)
  } else {
    next.copyWithin(index, index + 1, insertAt + 1)
  }
  next[insertAt] = patched
  return next
}

/**
 * Patch a single note update across every cached `notesKeys.lists()` query in place.
 *
 * Returns `true` when every cached list query was handled safely in place (zero `notes_list`
 * IPC refetch), or `false` when the caller should fall back to invalidating/refetching
 * (incomplete payload, external edit that may omit icon changes, in-flight fetch, unsupported
 * filter options, offset pagination, tag-filter enter/leave, or page-boundary sort drift).
 */
export function patchNoteUpdatedInLists(
  queryClient: QueryClient,
  event: NoteUpdatePatchInput | undefined
): boolean {
  if (
    !event ||
    typeof event.id !== 'string' ||
    !event.changes ||
    typeof event.changes !== 'object'
  ) {
    return false
  }
  // External updates (e.g. `notes_apply_template`) omit `emoji` and `iconColor` from `changes`,
  // so fall back to refetching so sidebar/list icons stay exact.
  if (event.source === 'external') {
    return false
  }

  const { changes } = event
  if (typeof changes.title !== 'string' || !isStringArray(changes.tags)) {
    return false
  }
  const nextModified = parseStrictDate(changes.modified)
  if (!nextModified) {
    return false
  }

  if (queryClient.isFetching({ queryKey: NOTES_LISTS_KEY }) > 0) {
    return false
  }

  const queries = queryClient.getQueriesData<NoteListResponse>({ queryKey: NOTES_LISTS_KEY })
  if (queries.length === 0) {
    return true
  }

  let sourceItemResolved = false
  let sourceItem: NoteListItem | undefined
  const getSourceItem = (): NoteListItem | undefined => {
    if (sourceItemResolved) return sourceItem
    sourceItemResolved = true
    for (const [, data] of queries) {
      if (!data) continue
      const found = data.notes.find((item) => item.id === event.id)
      if (found) {
        sourceItem = found
        break
      }
    }
    return sourceItem
  }

  const nextTitle = changes.title
  const nextTags = changes.tags
  const nextModifiedMs = nextModified.getTime()
  const hasPath = 'path' in changes && typeof changes.path === 'string'
  const nextPath = hasPath ? changes.path : undefined

  const targets: Array<{
    queryKey: readonly unknown[]
    index: number
    options: NoteListQueryOptions | undefined
  }> = []

  for (const [queryKey, data] of queries) {
    if (!data) continue
    const options = parseNoteListOptions(queryKey[2])
    if (options?.hasUnsupportedFilter) return false
    if (options?.offset && options.offset > 0) return false

    const sortBy = options?.sortBy ?? 'modified'
    const asc = options?.sortOrder === 'asc'
    const index = data.notes.findIndex((item) => item.id === event.id)

    if (index >= 0) {
      const existing = data.notes[index]
      if (!sourceItemResolved) {
        sourceItemResolved = true
        sourceItem = existing
      }
      if (nextPath !== undefined && nextPath !== existing.path) {
        return false
      }
      if (!matchesExactNoteListTags(nextTags, options?.tags)) {
        // Note left a tag-filtered list; fall back to refetch so pagination/total stay exact.
        return false
      }
      if (data.hasMore) {
        if (sortBy === 'title' && nextTitle !== existing.title) {
          return false
        }
        if (sortBy === 'modified') {
          const prevMs = toValidDate(existing.modified, EPOCH_DATE).getTime()
          if (asc && nextModifiedMs > prevMs) return false
          if (!asc && nextModifiedMs < prevMs) return false
        }
      }
      targets.push({ queryKey, index, options })
      continue
    }

    // Note is not in `data.notes`.
    const knownSource = getSourceItem()
    if (knownSource) {
      if (isJournalPath(knownSource.path) && !options?.includeJournals) continue
      if (options?.folder && !noteListFolderMatchesPath(options.folder, knownSource.path)) continue
    }

    if (options?.tags && options.tags.length > 0) {
      if (!matchesExactNoteListTags(nextTags, options.tags)) continue
      // Note now matches this tag filter and is not present in the cached slice.
      return false
    }

    if (data.hasMore) {
      if (sortBy === 'created') continue
      const last = data.notes[data.notes.length - 1]
      if (!last) return false
      if (sortBy === 'title') {
        const probe: NoteListItem = { ...last, id: event.id, title: nextTitle }
        if (compareTitle(probe, last, !asc) <= 0) return false
        continue
      }
      const lastMs = toValidDate(last.modified, EPOCH_DATE).getTime()
      if (asc ? nextModifiedMs <= lastMs : nextModifiedMs >= lastMs) {
        return false
      }
      continue
    }

    // Complete (`hasMore: false`) list without this note: if we couldn't prove folder exclusion,
    // fall back so a missing note is recovered.
    return false
  }

  const hasWordCount = typeof changes.wordCount === 'number'
  const nextWordCount = hasWordCount ? changes.wordCount : undefined
  const hasEmoji =
    'emoji' in changes && (typeof changes.emoji === 'string' || changes.emoji === null)
  const nextEmoji = hasEmoji ? (changes.emoji ?? null) : undefined
  const hasIconColor =
    'iconColor' in changes && (typeof changes.iconColor === 'string' || changes.iconColor === null)
  const nextIconColor = hasIconColor ? (changes.iconColor ?? null) : undefined
  const hasLocalOnly = 'localOnly' in changes && typeof changes.localOnly === 'boolean'
  const nextLocalOnly = hasLocalOnly ? changes.localOnly : undefined
  const hasSnippet =
    'snippet' in changes && (typeof changes.snippet === 'string' || changes.snippet === null)
  const nextSnippet = hasSnippet ? (changes.snippet ?? null) : undefined
  const hasAliases = 'aliases' in changes && isStringArray(changes.aliases)
  const nextAliases = hasAliases ? changes.aliases : undefined

  const noteId = event.id

  for (const { queryKey, index, options } of targets) {
    queryClient.setQueryData<NoteListResponse>(queryKey, (cached) => {
      if (!cached) return cached
      const existing = cached.notes[index]
      if (!existing || existing.id !== noteId) return cached

      const isTree = options?.fields === 'tree'
      const titleChanged = existing.title !== nextTitle
      const tagsChanged = !sameStringArray(existing.tags, nextTags)
      const prevMs = toValidDate(existing.modified, EPOCH_DATE).getTime()
      const modifiedChanged = prevMs !== nextModifiedMs
      const wordCountChanged = nextWordCount !== undefined && existing.wordCount !== nextWordCount
      const emojiChanged = hasEmoji && (existing.emoji ?? null) !== nextEmoji
      const iconColorChanged = hasIconColor && (existing.iconColor ?? null) !== nextIconColor
      const localOnlyChanged = hasLocalOnly && existing.localOnly !== nextLocalOnly
      const snippetChanged = !isTree && hasSnippet && (existing.snippet ?? null) !== nextSnippet
      const aliasesChanged =
        !isTree && nextAliases !== undefined && !sameStringArray(existing.aliases, nextAliases)

      if (
        !titleChanged &&
        !tagsChanged &&
        !modifiedChanged &&
        !wordCountChanged &&
        !emojiChanged &&
        !iconColorChanged &&
        !localOnlyChanged &&
        !snippetChanged &&
        !aliasesChanged
      ) {
        return cached
      }

      const patched: NoteListItem = {
        ...existing,
        ...(titleChanged ? { title: nextTitle } : {}),
        ...(tagsChanged ? { tags: nextTags } : {}),
        ...(modifiedChanged ? { modified: nextModified } : {}),
        ...(wordCountChanged ? { wordCount: nextWordCount } : {}),
        ...(emojiChanged ? { emoji: nextEmoji } : {}),
        ...(iconColorChanged ? { iconColor: nextIconColor } : {}),
        ...(localOnlyChanged ? { localOnly: nextLocalOnly } : {}),
        ...(snippetChanged ? { snippet: nextSnippet } : {}),
        ...(aliasesChanged ? { aliases: nextAliases } : {})
      }

      const sortBy = options?.sortBy ?? 'modified'
      const asc = options?.sortOrder === 'asc'
      let nextNotes: NoteListItem[]
      if (sortBy === 'title' && titleChanged) {
        nextNotes = repositionNoteInSortedList(cached.notes, index, patched, (a, b) =>
          compareTitle(a, b, !asc)
        )
      } else if (sortBy === 'modified' && modifiedChanged) {
        nextNotes = repositionNoteInSortedList(cached.notes, index, patched, (a, b) =>
          compareModified(a, b, asc)
        )
      } else {
        nextNotes = cached.notes.slice()
        nextNotes[index] = patched
      }

      return { ...cached, notes: nextNotes }
    })
  }

  return true
}

/**
 * Patch a cached single note (`['notes', 'note', id]`) in place for an `internal` update.
 *
 * Returns `true` when the cache entry was safely verified or patched in place (zero `notes_get`
 * IPC), or `false` when the caller must invalidate (external/sync source, missing cache entry,
 * in-flight read, large-file / omitted content, missing `frontmatter`, or unprovided `aliases`
 * change inside `frontmatter`).
 */
export function patchNoteInCache(
  queryClient: QueryClient,
  noteId: string,
  event: NoteUpdatePatchInput | undefined
): boolean {
  if (!event || event.id !== noteId || event.source !== 'internal') {
    return false
  }
  const { changes } = event
  if (!changes || typeof changes !== 'object') {
    return false
  }
  if (
    typeof changes.content !== 'string' ||
    typeof changes.title !== 'string' ||
    !isStringArray(changes.tags) ||
    !isPlainRecord(changes.frontmatter)
  ) {
    return false
  }
  if (changes.contentOmitted === true || changes.sizeClass === 'large-file') {
    return false
  }
  const nextModified = parseStrictDate(changes.modified)
  if (!nextModified) {
    return false
  }

  const key = ['notes', 'note', noteId] as const
  if (queryClient.isFetching({ queryKey: key }) > 0) {
    return false
  }
  const cached = queryClient.getQueryData<Note | null>(key)
  if (!cached || cached.contentOmitted || cached.sizeClass === 'large-file') {
    return false
  }
  if ('path' in changes && typeof changes.path === 'string' && changes.path !== cached.path) {
    return false
  }
  const nextFrontmatter = changes.frontmatter
  const hasAliases = 'aliases' in changes && isStringArray(changes.aliases)
  if (!hasAliases && !deepEqual(cached.frontmatter.aliases, nextFrontmatter.aliases)) {
    return false
  }
  const hasProperties = 'properties' in changes && changes.properties !== undefined
  if (hasProperties && !isPlainRecord(changes.properties)) {
    return false
  }
  const nextProperties =
    hasProperties && isPlainRecord(changes.properties) ? changes.properties : undefined

  const nextTitle = changes.title
  const nextContent = changes.content
  const nextTags = changes.tags
  const nextModifiedMs = nextModified.getTime()
  const hasHeaderTags = 'headerTags' in changes && isStringArray(changes.headerTags)
  const nextHeaderTags = hasHeaderTags ? changes.headerTags : undefined
  const nextAliases = hasAliases ? changes.aliases : undefined
  const hasWordCount = typeof changes.wordCount === 'number'
  const nextWordCount = hasWordCount ? changes.wordCount : undefined
  const hasEmoji =
    'emoji' in changes && (typeof changes.emoji === 'string' || changes.emoji === null)
  const nextEmoji = hasEmoji ? (changes.emoji ?? null) : undefined
  const hasIconColor =
    'iconColor' in changes && (typeof changes.iconColor === 'string' || changes.iconColor === null)
  const nextIconColor = hasIconColor ? (changes.iconColor ?? null) : undefined
  const hasLocalOnly = 'localOnly' in changes && typeof changes.localOnly === 'boolean'
  const nextLocalOnly = hasLocalOnly ? changes.localOnly : undefined

  queryClient.setQueryData<Note | null>(key, (current) => {
    if (!current || current.id !== noteId) return current
    const titleChanged = current.title !== nextTitle
    const contentChanged = current.content !== nextContent
    const tagsChanged = !sameStringArray(current.tags, nextTags)
    const headerTagsChanged =
      nextHeaderTags !== undefined && !sameStringArray(current.headerTags, nextHeaderTags)
    const aliasesChanged =
      nextAliases !== undefined && !sameStringArray(current.aliases, nextAliases)
    const frontmatterChanged = !deepEqual(current.frontmatter, nextFrontmatter)
    const propertiesChanged =
      nextProperties !== undefined && !deepEqual(current.properties, nextProperties)
    const prevMs = toValidDate(current.modified, EPOCH_DATE).getTime()
    const modifiedChanged = prevMs !== nextModifiedMs
    const wordCountChanged = nextWordCount !== undefined && current.wordCount !== nextWordCount
    const emojiChanged = hasEmoji && (current.emoji ?? null) !== nextEmoji
    const iconColorChanged = hasIconColor && (current.iconColor ?? null) !== nextIconColor
    const localOnlyChanged = hasLocalOnly && current.localOnly !== nextLocalOnly

    if (
      !titleChanged &&
      !contentChanged &&
      !tagsChanged &&
      !headerTagsChanged &&
      !aliasesChanged &&
      !frontmatterChanged &&
      !propertiesChanged &&
      !modifiedChanged &&
      !wordCountChanged &&
      !emojiChanged &&
      !iconColorChanged &&
      !localOnlyChanged
    ) {
      return current
    }

    return {
      ...current,
      ...(titleChanged ? { title: nextTitle } : {}),
      ...(contentChanged ? { content: nextContent } : {}),
      ...(tagsChanged ? { tags: nextTags } : {}),
      ...(headerTagsChanged ? { headerTags: nextHeaderTags } : {}),
      ...(aliasesChanged ? { aliases: nextAliases } : {}),
      ...(frontmatterChanged ? { frontmatter: nextFrontmatter } : {}),
      ...(propertiesChanged ? { properties: nextProperties } : {}),
      ...(modifiedChanged ? { modified: nextModified } : {}),
      ...(wordCountChanged ? { wordCount: nextWordCount } : {}),
      ...(emojiChanged ? { emoji: nextEmoji } : {}),
      ...(iconColorChanged ? { iconColor: nextIconColor } : {}),
      ...(localOnlyChanged ? { localOnly: nextLocalOnly } : {})
    }
  })

  return true
}
