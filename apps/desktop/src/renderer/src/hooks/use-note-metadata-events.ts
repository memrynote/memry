/**
 * The one owner of the events that refresh the tag list, the folder list and the tag categories.
 *
 * Call it once in App.tsx. The hooks that read these lists (`useNoteTagsQuery`,
 * `useNoteFoldersQuery`, `useTagCategories`) mount once per task row, widget or panel, and a
 * subscription inside each made every mount read the list again once its listener went live
 * (#4270), which defeats `METADATA_STALE_TIME`. Here the listeners go live once and invalidate
 * the cache keys, so every mounted reader reads once. The folder list goes through the shared
 * refresher (`holdQueryRefresher`): a first sync creates thousands of notes, and a walk of every
 * vault directory per created note kept the app busy long after the notes landed (Electron #5390).
 */

import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  onFolderConfigUpdated,
  onNoteCreated,
  onNoteDeleted,
  onNoteEventsDropped,
  onNoteMoved,
  onNoteRenamed,
  onTagsChanged
} from '@/services/notes-service'
import { onTagCategoriesChanged } from '@/services/tags-service'
import { subscribeToEvents } from '@/services/tauri-event'
import {
  bySource,
  holdQueryRefresher,
  notesKeys,
  rereadQueries,
  type RefreshTriggers
} from './use-notes-query'

// Electron `apps/desktop/src/renderer/src/hooks/use-notes-query.ts:232-238`.
const folderTriggers: RefreshTriggers = (request) =>
  subscribeToEvents(
    [
      (live) => onNoteCreated(bySource(request), live),
      (live) => onNoteDeleted(bySource(request), live),
      (live) => onNoteMoved(() => request(true), live),
      (live) => onNoteRenamed(() => request(true), live),
      (live) => onFolderConfigUpdated(() => request(true), live),
      (live) => onNoteEventsDropped(() => request(true), live)
    ],
    () => request(true)
  )

export function useNoteMetadataEvents(): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    // A list's first read may still be out when its change lands: `rereadQueries` makes the
    // re-read a new read instead of folding it into the one that began before the change.
    const invalidateTags = () => rereadQueries(queryClient, notesKeys.tags())
    // The category rows and the tags' `categoryId` change together: a drag that moves a tag
    // between categories must show without waiting for an unrelated tag event.
    const invalidateCategories = () => {
      rereadQueries(queryClient, notesKeys.tagCategories())
      invalidateTags()
    }

    // A change before a listener went live sent its event to nobody: read again once it is.
    const unsubTags = subscribeToEvents(
      [
        (live) => onTagsChanged(invalidateTags, live),
        (live) => onTagCategoriesChanged(invalidateCategories, live)
      ],
      invalidateCategories
    )
    const folders = holdQueryRefresher(queryClient, notesKeys.folders(), folderTriggers)

    return () => {
      unsubTags()
      folders.release()
    }
  }, [queryClient])
}
