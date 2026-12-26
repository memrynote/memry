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
}

/** Normalize separators and strip leading slashes from a vault-relative path. */
export function normalizeVaultPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\/+/, '')
}

/** Strip a leading `notes/` segment and trailing slashes so paths match folder-view scopes. */
export function stripNotesPrefix(path: string): string {
  const normalized = normalizeVaultPath(path).replace(/\/+$/, '')
  return normalized.startsWith('notes/') ? normalized.slice('notes/'.length) : normalized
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
 * True when a folder view scoped to `scopeFolderPath` (`''` for vault root) can include
 * a note at `notePath`, including descendants and paired folder notes (`X.md` for folder `X`).
 */
export function folderScopeMatchesNotePath(scopeFolderPath: string, notePath: string): boolean {
  const scope = stripNotesPrefix(scopeFolderPath)
  if (scope === '') {
    return !isJournalPath(notePath)
  }
  const rel = stripNotesPrefix(notePath)
  if (rel === scope || rel.startsWith(`${scope}/`)) return true
  if (rel.endsWith('.md') && rel.slice(0, -'.md'.length) === scope) return true
  return false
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

const NOTES_LISTS_KEY = ['notes', 'list'] as const

function parseNoteListOptions(raw: unknown): NoteListQueryOptions | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const folder = 'folder' in raw && typeof raw.folder === 'string' ? raw.folder : undefined
  const rawSortBy = 'sortBy' in raw ? raw.sortBy : undefined
  const sortBy =
    rawSortBy === 'modified' || rawSortBy === 'created' || rawSortBy === 'title'
      ? rawSortBy
      : undefined
  return { folder, sortBy }
}

/**
 * Patch a single same-folder rename across every cached `notesKeys.lists()` query in place.
 *
 * Returns `true` when every cached list query was handled safely in place (so no full
 * `notes_list` IPC refetch is needed), or `false` when the caller should fall back to
 * invalidating/refetching (missing payload, cross-folder move, in-flight fetch, title-sorted
 * paginated boundary, or note absent from a matching list).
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

  const targets: Array<{ queryKey: readonly unknown[]; index: number }> = []

  for (const [queryKey, data] of queries) {
    if (!data) continue
    const options = parseNoteListOptions(queryKey[2])
    const index = data.notes.findIndex((item) => item.id === event.id)

    if (index >= 0) {
      const existing = data.notes[index]
      if (event.oldPath === undefined && !isSameFolderRename(existing.path, event.newPath)) {
        return false
      }
      if (options?.sortBy === 'title' && data.hasMore) {
        return false
      }
      targets.push({ queryKey, index })
    } else {
      if (options?.folder && !folderScopeMatchesNotePath(options.folder, event.newPath)) {
        continue
      }
      return false
    }
  }

  const { id, newTitle, newPath, modified } = event

  for (const { queryKey, index } of targets) {
    queryClient.setQueryData<NoteListResponse>(queryKey, (cached) => {
      if (!cached) return cached
      const existing = cached.notes[index]
      if (!existing || existing.id !== id) return cached
      if (existing.title === newTitle && existing.path === newPath) {
        return cached
      }
      const nextNotes = cached.notes.slice()
      nextNotes[index] = {
        ...existing,
        title: newTitle,
        path: newPath,
        ...(modified ? { modified } : {})
      }
      return { ...cached, notes: nextNotes }
    })
  }

  return true
}

export interface NotePathDiffResult {
  membershipChanged: boolean
  renamedPaths: Array<{ oldPath: string; newPath: string }>
}

/**
 * Compare two `notes` arrays to determine whether note membership/folders changed
 * (requiring a `notes_get_all_positions` refetch) or whether at most same-folder renames
 * occurred (which can remap `notePositions` keys in place).
 */
export function diffNotesForPositions(
  prev: readonly NoteListItem[],
  next: readonly NoteListItem[]
): NotePathDiffResult {
  if (prev.length !== next.length) {
    return { membershipChanged: true, renamedPaths: [] }
  }
  const renamedPaths: Array<{ oldPath: string; newPath: string }> = []
  for (let i = 0; i < prev.length; i++) {
    const before = prev[i]
    const after = next[i]
    if (before.id !== after.id) {
      return { membershipChanged: true, renamedPaths: [] }
    }
    if (before.path !== after.path) {
      if (!isSameFolderRename(before.path, after.path)) {
        return { membershipChanged: true, renamedPaths: [] }
      }
      renamedPaths.push({ oldPath: before.path, newPath: after.path })
    }
  }
  return { membershipChanged: false, renamedPaths }
}
