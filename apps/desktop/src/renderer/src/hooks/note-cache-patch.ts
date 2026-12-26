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
  const rawSortBy = 'sortBy' in raw ? raw.sortBy : undefined
  const sortBy =
    rawSortBy === 'modified' || rawSortBy === 'created' || rawSortBy === 'title'
      ? rawSortBy
      : undefined
  const rawSortOrder = 'sortOrder' in raw ? raw.sortOrder : undefined
  const sortOrder = rawSortOrder === 'asc' || rawSortOrder === 'desc' ? rawSortOrder : undefined
  return { folder, sortBy, sortOrder }
}

function compareTitle(a: NoteListItem, b: NoteListItem, desc: boolean): number {
  const cmp = a.title.localeCompare(b.title)
  if (cmp !== 0) return desc ? -cmp : cmp
  return a.id.localeCompare(b.id)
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
      if (options?.folder && !folderScopeMatchesNotePath(options.folder, event.newPath)) {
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

export interface NotePathDiffResult {
  membershipChanged: boolean
  renamedPaths: Array<{ oldPath: string; newPath: string }>
}

/**
 * Compare two `notes` arrays to determine whether note membership/folders changed
 * (requiring a `notes_get_all_positions` refetch) or whether at most same-folder renames
 * and/or order permutations occurred (which can remap `notePositions` keys in place).
 */
export function diffNotesForPositions(
  prev: readonly NoteListItem[],
  next: readonly NoteListItem[]
): NotePathDiffResult {
  if (prev.length !== next.length) {
    return { membershipChanged: true, renamedPaths: [] }
  }

  const renamedPaths: Array<{ oldPath: string; newPath: string }> = []
  let orderDiffers = false

  for (let i = 0; i < prev.length; i++) {
    const before = prev[i]
    const after = next[i]
    if (before.id !== after.id) {
      orderDiffers = true
      break
    }
    if (before.path !== after.path) {
      if (!isSameFolderRename(before.path, after.path)) {
        return { membershipChanged: true, renamedPaths: [] }
      }
      renamedPaths.push({ oldPath: before.path, newPath: after.path })
    }
  }

  if (!orderDiffers) {
    return { membershipChanged: false, renamedPaths }
  }

  // Fallback for order-only changes (e.g. modified-DESC bump or title re-sort after rename).
  const prevPathById = new Map<string, string>()
  for (const item of prev) {
    prevPathById.set(item.id, item.path)
  }
  const permutedRenames: Array<{ oldPath: string; newPath: string }> = []
  for (const item of next) {
    const oldPath = prevPathById.get(item.id)
    if (oldPath === undefined) {
      return { membershipChanged: true, renamedPaths: [] }
    }
    if (oldPath !== item.path) {
      if (!isSameFolderRename(oldPath, item.path)) {
        return { membershipChanged: true, renamedPaths: [] }
      }
      permutedRenames.push({ oldPath, newPath: item.path })
    }
  }

  return { membershipChanged: false, renamedPaths: permutedRenames }
}
