import { foldTag } from '@memry/shared/tag-fold'
import type { QueryClient } from '@tanstack/react-query'
import type { NoteListItem, NoteListResponse } from '@/services/notes-service'

export interface NoteRenamePatchInput {
  id?: string
  oldPath?: string
  newPath?: string
  newTitle?: string
  modified?: Date
}

export interface NoteListQueryOptions {
  folder?: string
  tags?: string[]
  sortBy?: 'modified' | 'created' | 'title'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  includeJournals?: boolean
}

export interface NoteCreatePatchInput {
  note?: NoteListItem
  source?: string
}

export interface NoteDeletePatchInput {
  id?: string
  path?: string
  source?: string
}

export interface NoteMovePatchInput {
  id?: string
  oldPath?: string
  newPath?: string
  modified?: Date
}

const NOTES_LISTS_KEY = ['notes', 'list'] as const
export const FOLDER_CONFIGS_KEY = ['notes', 'folder-config'] as const
export const TEMPLATES_LIST_KEY = ['templates', 'list'] as const

export function folderConfigQueryKey(folderPath: string): readonly [string, string, string] {
  return [...FOLDER_CONFIGS_KEY, folderPath] as const
}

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

/** True when both paths exist and stay in the same directory. */
export function isSameFolderRename(
  oldPath: string | undefined,
  newPath: string | undefined
): boolean {
  return (
    typeof oldPath === 'string' &&
    typeof newPath === 'string' &&
    parentFolderOf(oldPath) === parentFolderOf(newPath)
  )
}

/** True when a vault-relative path lives under the journal folder. */
export function isJournalPath(path: string): boolean {
  const normalized = normalizeVaultPath(path)
  return normalized === 'journal' || normalized.startsWith('journal/')
}

/**
 * The folder a markdown file pairs with as its folder note (`X.md` -> `X`, `dir/X.md` -> `dir/X`),
 * matching `memry_core::domain::folder_view::paired_folder_path`. Returns `null` for journal
 * entries and non-markdown files.
 */
export function pairedFolderPathOf(path: string): string | null {
  const normalized = normalizeVaultPath(path)
  if (!normalized || isJournalPath(normalized)) return null
  if (!normalized.endsWith('.md')) return null
  const stem = normalized.slice(0, -'.md'.length)
  return stem.length > 0 && !stem.endsWith('/') ? stem : null
}

/**
 * True when a folder view scoped to `scopeFolderPath` (`''` for vault root) can include
 * a note at `notePath`, including descendants and paired folder notes (`X.md` for folder `X`).
 * Both paths are vault-relative (a top-level user folder named `notes` is preserved verbatim).
 */
export function folderScopeMatchesNotePath(scopeFolderPath: string, notePath: string): boolean {
  const scope = normalizeVaultPath(scopeFolderPath).replace(/\/+$/, '')
  const rel = normalizeVaultPath(notePath)
  if (scope === '') {
    return !isJournalPath(rel)
  }
  if (rel.startsWith(`${scope}/`)) return true
  return pairedFolderPathOf(rel) === scope
}

/**
 * True when a tag scope key (`tag:foo` or `tag:foo+bar`) matches a note's tag list.
 * Tags match case-insensitively and hierarchically (`work/sub` matches `work`).
 */
export function tagScopeMatchesTags(scopeKeyStr: string, tags: readonly string[]): boolean {
  if (!scopeKeyStr.startsWith('tag:') || tags.length === 0) return false
  const required = scopeKeyStr
    .slice('tag:'.length)
    .split('+')
    .filter((tag) => tag.length > 0)
  if (required.length === 0) return false
  const folded = tags.map((tag) => foldTag(tag))
  return required.every((req) =>
    folded.some((noteTag) => noteTag === req || noteTag.startsWith(`${req}/`))
  )
}

function parseNoteListOptions(raw: unknown): NoteListQueryOptions | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const folder = 'folder' in raw && typeof raw.folder === 'string' ? raw.folder : undefined
  const tags =
    'tags' in raw && Array.isArray(raw.tags)
      ? raw.tags.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0)
      : undefined
  const rawSortBy = 'sortBy' in raw ? raw.sortBy : undefined
  const sortBy =
    rawSortBy === 'modified' || rawSortBy === 'created' || rawSortBy === 'title'
      ? rawSortBy
      : undefined
  const rawSortOrder = 'sortOrder' in raw ? raw.sortOrder : undefined
  const sortOrder = rawSortOrder === 'asc' || rawSortOrder === 'desc' ? rawSortOrder : undefined
  const limit = 'limit' in raw && typeof raw.limit === 'number' ? raw.limit : undefined
  const offset = 'offset' in raw && typeof raw.offset === 'number' ? raw.offset : undefined
  const includeJournals =
    'includeJournals' in raw && typeof raw.includeJournals === 'boolean'
      ? raw.includeJournals
      : undefined
  return { folder, tags, sortBy, sortOrder, limit, offset, includeJournals }
}

function compareTitle(a: NoteListItem, b: NoteListItem, desc: boolean): number {
  const cmp = a.title.localeCompare(b.title)
  if (cmp !== 0) return desc ? -cmp : cmp
  return a.id.localeCompare(b.id)
}

function toValidDate(value: unknown, fallback: Date): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return fallback
}

function normalizeListItem(raw: NoteListItem): NoteListItem {
  const now = new Date()
  return {
    ...raw,
    title: typeof raw.title === 'string' ? raw.title : '',
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    created: toValidDate(raw.created, now),
    modified: toValidDate(raw.modified, now)
  }
}

/** Strict folder-prefix check matching Rust `note_list::list` (excludes paired `Work.md`). */
function noteListFolderMatchesPath(folder: string, notePath: string): boolean {
  const scope = normalizeVaultPath(folder).replace(/\/+$/, '')
  const rel = normalizeVaultPath(notePath)
  if (scope === '') return !isJournalPath(rel)
  return rel.startsWith(`${scope}/`)
}

/** Exact folded tag equality matching Rust `note_list::list` (`tag_folded = ?`). */
function matchesExactNoteListTags(
  noteTags: readonly string[] | undefined,
  requiredTags: readonly string[] | undefined
): boolean {
  if (!requiredTags || requiredTags.length === 0) return true
  if (!noteTags || noteTags.length === 0) return false
  const folded = new Set(noteTags.map((tag) => foldTag(tag)))
  return requiredTags.every((req) => folded.has(foldTag(req)))
}

function matchesNoteListFilters(
  item: Pick<NoteListItem, 'path' | 'tags'>,
  options: NoteListQueryOptions | undefined
): boolean {
  if (isJournalPath(item.path) && !options?.includeJournals) return false
  if (options?.folder && !noteListFolderMatchesPath(options.folder, item.path)) return false
  if (!matchesExactNoteListTags(item.tags, options?.tags)) return false
  return true
}

function insertNoteIntoList(
  notes: readonly NoteListItem[],
  item: NoteListItem,
  options: NoteListQueryOptions | undefined
): NoteListItem[] {
  const next = notes.slice()
  if (options?.sortBy === 'title') {
    next.push(item)
    next.sort((a, b) => compareTitle(a, b, options.sortOrder === 'desc'))
  } else if (options?.sortOrder === 'asc') {
    next.push(item)
  } else {
    next.unshift(item)
  }
  if (options?.limit && options.limit > 0 && next.length > options.limit) {
    next.length = options.limit
  }
  return next
}

/**
 * True when the parent folder of `notePath` is vault root or already present in the cached
 * folder list, so creating or moving a note there cannot add a new directory to the sidebar.
 */
export function isKnownFolderForNotePath(queryClient: QueryClient, notePath: string): boolean {
  const parent = parentFolderOf(notePath)
  if (parent === '') return true
  const cachedFolders = queryClient.getQueryData<Array<{ path: string }>>(['notes', 'folders'])
  if (!cachedFolders) return false
  return cachedFolders.some((folder) => normalizeVaultPath(folder.path) === parent)
}

/**
 * Patch a single same-folder rename across every cached `notesKeys.lists()` query in place.
 *
 * Returns `true` when every cached list query was handled safely in place (so no full
 * `notes_list` IPC refetch is needed), or `false` when the caller should fall back to
 * invalidating/refetching (missing payload, cross-folder move, in-flight fetch, paginated
 * boundary drift, or note absent from a matching list).
 */
export function patchNoteRenamedInLists(
  queryClient: QueryClient,
  event: NoteRenamePatchInput | undefined
): boolean {
  if (
    !event ||
    typeof event.id !== 'string' ||
    typeof event.newTitle !== 'string' ||
    typeof event.newPath !== 'string'
  ) {
    return false
  }

  if (event.oldPath !== undefined && !isSameFolderRename(event.oldPath, event.newPath)) {
    return false
  }

  if (queryClient.isFetching({ queryKey: NOTES_LISTS_KEY }) > 0) {
    return false
  }

  const queries = queryClient.getQueriesData<NoteListResponse>({ queryKey: NOTES_LISTS_KEY })
  if (queries.length === 0) {
    return true
  }

  const targets: Array<{
    queryKey: readonly unknown[]
    index: number
    options: NoteListQueryOptions | undefined
  }> = []

  for (const [queryKey, data] of queries) {
    if (!data) continue
    const options = parseNoteListOptions(queryKey[2])
    const index = data.notes.findIndex((item) => item.id === event.id)

    if (index >= 0) {
      const existing = data.notes[index]
      if (event.oldPath === undefined && !isSameFolderRename(existing.path, event.newPath)) {
        return false
      }
      if (data.hasMore) {
        if (options?.sortBy === 'title') return false
        // Ascending modified pagination would shift this note past the page boundary when bumped.
        if (
          (options?.sortBy === undefined || options.sortBy === 'modified') &&
          options?.sortOrder === 'asc'
        ) {
          return false
        }
      }
      targets.push({ queryKey, index, options })
    } else {
      if (options?.folder && !noteListFolderMatchesPath(options.folder, event.newPath)) {
        continue
      }
      return false
    }
  }

  const { id, newTitle, newPath } = event
  const nextModified = event.modified ?? new Date()

  for (const { queryKey, index, options } of targets) {
    queryClient.setQueryData<NoteListResponse>(queryKey, (cached) => {
      if (!cached) return cached
      const existing = cached.notes[index]
      if (!existing || existing.id !== id) return cached
      if (existing.title === newTitle && existing.path === newPath) {
        return cached
      }
      const patched: NoteListItem = {
        ...existing,
        title: newTitle,
        path: newPath,
        modified: nextModified
      }
      const nextNotes = cached.notes.slice()
      nextNotes[index] = patched

      if (options?.sortBy === 'title') {
        nextNotes.sort((a, b) => compareTitle(a, b, options.sortOrder === 'desc'))
      } else if (options?.sortBy === undefined || options.sortBy === 'modified') {
        // Rename bumps `modified_at` to now: move to head (desc/default) or tail (asc).
        if (options?.sortOrder === 'asc') {
          nextNotes.splice(index, 1)
          nextNotes.push(patched)
        } else if (index > 0) {
          nextNotes.splice(index, 1)
          nextNotes.unshift(patched)
        }
      }

      return { ...cached, notes: nextNotes }
    })
  }

  return true
}

/**
 * Patch a newly created note across every cached `notesKeys.lists()` query in place.
 *
 * Returns `true` when every cached list query was handled safely in place (zero `notes_list`
 * IPC refetch), or `false` when the caller should fall back to invalidating/refetching
 * (missing payload, in-flight fetch, non-zero offset, or paginated title-sorted list).
 */
export function patchNoteCreatedInLists(
  queryClient: QueryClient,
  event: NoteCreatePatchInput | undefined
): boolean {
  if (!event?.note || typeof event.note.id !== 'string' || typeof event.note.path !== 'string') {
    return false
  }

  if (queryClient.isFetching({ queryKey: NOTES_LISTS_KEY }) > 0) {
    return false
  }

  const queries = queryClient.getQueriesData<NoteListResponse>({ queryKey: NOTES_LISTS_KEY })
  if (queries.length === 0) return true

  const noteItem = normalizeListItem(event.note)
  const updates: Array<{
    queryKey: readonly unknown[]
    options: NoteListQueryOptions | undefined
    bumpTotalOnly: boolean
  }> = []

  for (const [queryKey, data] of queries) {
    if (!data) continue
    const options = parseNoteListOptions(queryKey[2])
    if (options?.offset && options.offset > 0) return false
    if (!matchesNoteListFilters(noteItem, options)) continue
    if (data.notes.some((item) => item.id === noteItem.id)) continue

    if (data.hasMore) {
      // Synced notes may carry older timestamps that do not belong on page 1.
      if (event.source === 'sync' || options?.sortBy === 'title') return false
      if (options?.sortOrder === 'asc') {
        updates.push({ queryKey, options, bumpTotalOnly: true })
        continue
      }
    }
    updates.push({ queryKey, options, bumpTotalOnly: false })
  }

  for (const { queryKey, options, bumpTotalOnly } of updates) {
    queryClient.setQueryData<NoteListResponse>(queryKey, (cached) => {
      if (!cached) return cached
      if (cached.notes.some((item) => item.id === noteItem.id)) return cached
      const nextTotal = cached.total + 1
      if (bumpTotalOnly) {
        return { ...cached, total: nextTotal, hasMore: true }
      }
      const nextNotes = insertNoteIntoList(cached.notes, noteItem, options)
      return {
        ...cached,
        notes: nextNotes,
        total: nextTotal,
        hasMore: nextNotes.length < nextTotal
      }
    })
  }

  return true
}

/**
 * Patch a deleted note across every cached `notesKeys.lists()` query in place.
 *
 * Returns `true` when every cached list query was handled safely in place, or `false`
 * when the caller should fall back to refetching (missing id, in-flight fetch, offset page,
 * or tag-filtered paginated list where an off-page note's tags are unknown).
 */
function removeNoteFromList(cached: NoteListResponse, id: string): NoteListResponse {
  const idx = cached.notes.findIndex((item) => item.id === id)
  if (idx < 0) return cached
  const nextNotes = [...cached.notes.slice(0, idx), ...cached.notes.slice(idx + 1)]
  const nextTotal = Math.max(nextNotes.length, cached.total - 1)
  return { ...cached, notes: nextNotes, total: nextTotal, hasMore: nextNotes.length < nextTotal }
}

function decrementListTotal(cached: NoteListResponse): NoteListResponse {
  const nextTotal = Math.max(cached.notes.length, cached.total - 1)
  if (nextTotal === cached.total) return cached
  return { ...cached, total: nextTotal, hasMore: cached.notes.length < nextTotal }
}

export function patchNoteDeletedInLists(
  queryClient: QueryClient,
  event: NoteDeletePatchInput | undefined
): boolean {
  if (!event || typeof event.id !== 'string' || typeof event.path !== 'string') return false
  if (queryClient.isFetching({ queryKey: NOTES_LISTS_KEY }) > 0) return false

  const queries = queryClient.getQueriesData<NoteListResponse>({ queryKey: NOTES_LISTS_KEY })
  if (queries.length === 0) return true

  const updates: Array<{
    queryKey: readonly unknown[]
    mode: 'remove' | 'decrement-total'
  }> = []

  for (const [queryKey, data] of queries) {
    if (!data) continue
    const options = parseNoteListOptions(queryKey[2])
    if (options?.offset && options.offset > 0) return false

    const index = data.notes.findIndex((item) => item.id === event.id)
    if (index >= 0) {
      updates.push({ queryKey, mode: 'remove' })
      continue
    }

    if (!data.hasMore) continue
    if (options?.tags && options.tags.length > 0) return false
    if (typeof event.path !== 'string') return false
    if (isJournalPath(event.path) && !options?.includeJournals) continue
    if (options?.folder && !noteListFolderMatchesPath(options.folder, event.path)) continue
    updates.push({ queryKey, mode: 'decrement-total' })
  }

  const deletedId = event.id
  for (const { queryKey, mode } of updates) {
    queryClient.setQueryData<NoteListResponse>(queryKey, (cached) => {
      if (!cached) return cached
      return mode === 'decrement-total'
        ? decrementListTotal(cached)
        : removeNoteFromList(cached, deletedId)
    })
  }

  return true
}

/**
 * Patch a moved note across every cached `notesKeys.lists()` query in place.
 *
 * Updates the note's `path` (and `modified` timestamp) inside unfiltered lists such as the
 * sidebar tree, removes it from source folder-scoped lists, and inserts it into destination
 * folder-scoped lists when its metadata is present in any cached list. Falls back to `false`
 * on in-flight fetches, offset pages, journal moves, or missing metadata for destination lists.
 */
export function patchNoteMovedInLists(
  queryClient: QueryClient,
  event: NoteMovePatchInput | undefined
): boolean {
  if (
    !event ||
    typeof event.id !== 'string' ||
    typeof event.oldPath !== 'string' ||
    typeof event.newPath !== 'string'
  ) {
    return false
  }

  if (isJournalPath(event.oldPath) || isJournalPath(event.newPath)) {
    return false
  }

  if (queryClient.isFetching({ queryKey: NOTES_LISTS_KEY }) > 0) {
    return false
  }

  const queries = queryClient.getQueriesData<NoteListResponse>({ queryKey: NOTES_LISTS_KEY })
  if (queries.length === 0) return true

  let sourceItem: NoteListItem | undefined
  for (const [, data] of queries) {
    if (!data) continue
    const found = data.notes.find((item) => item.id === event.id)
    if (found) {
      sourceItem = found
      break
    }
  }

  type MoveAction =
    | { queryKey: readonly unknown[]; kind: 'update'; options: NoteListQueryOptions | undefined }
    | { queryKey: readonly unknown[]; kind: 'remove' }
    | { queryKey: readonly unknown[]; kind: 'decrement-total' }
    | {
        queryKey: readonly unknown[]
        kind: 'insert'
        options: NoteListQueryOptions | undefined
        bumpTotalOnly: boolean
        preserveTotal: boolean
      }

  const actions: MoveAction[] = []

  for (const [queryKey, data] of queries) {
    if (!data) continue
    const options = parseNoteListOptions(queryKey[2])
    if (options?.offset && options.offset > 0) return false

    const wasInFolder = !options?.folder || noteListFolderMatchesPath(options.folder, event.oldPath)
    const nowInFolder = !options?.folder || noteListFolderMatchesPath(options.folder, event.newPath)
    const index = data.notes.findIndex((item) => item.id === event.id)

    if (!wasInFolder && !nowInFolder) continue

    if (wasInFolder && !nowInFolder) {
      if (index >= 0) {
        actions.push({ queryKey, kind: 'remove' })
      } else if (data.hasMore) {
        if (options?.tags && options.tags.length > 0 && !sourceItem) return false
        if (!sourceItem || matchesExactNoteListTags(sourceItem.tags, options?.tags)) {
          actions.push({ queryKey, kind: 'decrement-total' })
        }
      }
      continue
    }

    if (!wasInFolder && nowInFolder) {
      if (!sourceItem) return false
      if (!matchesExactNoteListTags(sourceItem.tags, options?.tags)) continue
      if (index >= 0) {
        actions.push({ queryKey, kind: 'update', options })
        continue
      }
      if (data.hasMore) {
        if (options?.sortBy === 'title') return false
        if (options?.sortOrder === 'asc') {
          actions.push({
            queryKey,
            kind: 'insert',
            options,
            bumpTotalOnly: true,
            preserveTotal: false
          })
          continue
        }
      }
      actions.push({
        queryKey,
        kind: 'insert',
        options,
        bumpTotalOnly: false,
        preserveTotal: false
      })
      continue
    }

    // Remained in scope (e.g., unfiltered sidebar tree or move within a parent folder).
    if (index >= 0) {
      if (
        data.hasMore &&
        (options?.sortBy === undefined || options.sortBy === 'modified') &&
        options?.sortOrder === 'asc'
      ) {
        return false
      }
      actions.push({ queryKey, kind: 'update', options })
    } else if (data.hasMore) {
      // Off-page item moved within scope: if sorted by modified DESC, promote to page 1
      // without changing `total` (the note was already counted in this scope).
      if (
        (options?.sortBy === undefined || options.sortBy === 'modified') &&
        options?.sortOrder !== 'asc'
      ) {
        if (!sourceItem) return false
        if (!matchesExactNoteListTags(sourceItem.tags, options?.tags)) continue
        actions.push({
          queryKey,
          kind: 'insert',
          options,
          bumpTotalOnly: false,
          preserveTotal: true
        })
      }
    } else {
      if (options?.tags && options.tags.length > 0) {
        if (!sourceItem) continue
        if (!matchesExactNoteListTags(sourceItem.tags, options.tags)) continue
      }
      return false
    }
  }

  const { id, newPath } = event
  const nextModified = event.modified ?? new Date()

  for (const action of actions) {
    queryClient.setQueryData<NoteListResponse>(action.queryKey, (cached) => {
      if (!cached) return cached
      if (action.kind === 'remove') return removeNoteFromList(cached, id)
      if (action.kind === 'decrement-total') return decrementListTotal(cached)
      if (action.kind === 'insert') {
        if (!sourceItem || cached.notes.some((item) => item.id === id)) return cached
        const movedItem: NoteListItem = { ...sourceItem, path: newPath, modified: nextModified }
        const nextTotal = action.preserveTotal ? cached.total : cached.total + 1
        if (action.bumpTotalOnly) return { ...cached, total: nextTotal, hasMore: true }
        const nextNotes = insertNoteIntoList(cached.notes, movedItem, action.options)
        return {
          ...cached,
          notes: nextNotes,
          total: nextTotal,
          hasMore: nextNotes.length < nextTotal
        }
      }
      const idx = cached.notes.findIndex((item) => item.id === id)
      if (idx < 0) return cached
      const existing = cached.notes[idx]
      if (existing.path === newPath) return cached
      const patched: NoteListItem = { ...existing, path: newPath, modified: nextModified }
      const nextNotes = cached.notes.slice()
      nextNotes[idx] = patched
      if (action.options?.sortBy === undefined || action.options.sortBy === 'modified') {
        if (action.options?.sortOrder === 'asc') {
          nextNotes.splice(idx, 1)
          nextNotes.push(patched)
        } else if (idx > 0) {
          nextNotes.splice(idx, 1)
          nextNotes.unshift(patched)
        }
      }
      return { ...cached, notes: nextNotes }
    })
  }

  return true
}

export interface NotePathDiffResult {
  membershipChanged: boolean
  renamedPaths: Array<{ oldPath: string; newPath: string }>
  removedPaths: string[]
  affectedFolders: string[]
}

const MAX_INCREMENTAL_POSITION_FOLDERS = 3
const MAX_INCREMENTAL_REMOVED_PATHS = 10

/**
 * Compare two `notes` arrays to classify how `notePositions` should update:
 * - Same-folder renames and small deletes patch `notePositions` in place with 0 IPCs.
 * - Single/small creates and cross-folder moves (<= 3 destination folders) refresh only those
 *   folders via `notes_get_positions(folder)` instead of refetching all 15k positions.
 * - Empty-to-non-empty vault transitions or bulk membership changes set `membershipChanged: true`
 *   so the caller falls back to `notes_get_all_positions()`.
 */
export function diffNotesForPositions(
  prev: readonly NoteListItem[],
  next: readonly NoteListItem[]
): NotePathDiffResult {
  if (prev.length === 0) {
    return {
      membershipChanged: next.length > 0,
      renamedPaths: [],
      removedPaths: [],
      affectedFolders: []
    }
  }

  const renamedPaths: Array<{ oldPath: string; newPath: string }> = []
  const removedPaths: string[] = []
  const affectedFolders = new Set<string>()

  if (prev.length === next.length) {
    let orderDiffers = false
    for (let i = 0; i < prev.length; i++) {
      const before = prev[i]
      const after = next[i]
      if (before.id !== after.id) {
        orderDiffers = true
        break
      }
      if (before.path !== after.path) {
        if (isSameFolderRename(before.path, after.path)) {
          renamedPaths.push({ oldPath: before.path, newPath: after.path })
        } else {
          removedPaths.push(before.path)
          affectedFolders.add(parentFolderOf(after.path))
        }
      }
    }

    if (!orderDiffers) {
      if (affectedFolders.size > MAX_INCREMENTAL_POSITION_FOLDERS) {
        return {
          membershipChanged: true,
          renamedPaths: [],
          removedPaths: [],
          affectedFolders: []
        }
      }
      return {
        membershipChanged: false,
        renamedPaths,
        removedPaths,
        affectedFolders: [...affectedFolders]
      }
    }
    renamedPaths.length = 0
    removedPaths.length = 0
    affectedFolders.clear()
  }

  const prevPathById = new Map<string, string>()
  for (const item of prev) {
    prevPathById.set(item.id, item.path)
  }

  const nextIds = new Set<string>()
  for (const item of next) {
    nextIds.add(item.id)
    const oldPath = prevPathById.get(item.id)
    if (oldPath === undefined) {
      affectedFolders.add(parentFolderOf(item.path))
    } else if (oldPath !== item.path) {
      if (isSameFolderRename(oldPath, item.path)) {
        renamedPaths.push({ oldPath, newPath: item.path })
      } else {
        removedPaths.push(oldPath)
        affectedFolders.add(parentFolderOf(item.path))
      }
    }
  }

  for (const [id, oldPath] of prevPathById) {
    if (!nextIds.has(id)) {
      removedPaths.push(oldPath)
    }
  }

  if (
    affectedFolders.size > MAX_INCREMENTAL_POSITION_FOLDERS ||
    removedPaths.length > MAX_INCREMENTAL_REMOVED_PATHS
  ) {
    return {
      membershipChanged: true,
      renamedPaths: [],
      removedPaths: [],
      affectedFolders: []
    }
  }

  return {
    membershipChanged: false,
    renamedPaths,
    removedPaths,
    affectedFolders: [...affectedFolders]
  }
}
