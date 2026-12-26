import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { getI18n } from 'react-i18next'
import { useT } from '@memry/i18n/renderer'
import { dateFromJournalId } from '@memry/contracts/journal-api'
import { JOURNAL_DATE_KEY } from '@/pages/journal-view-state'
import { onNoteOutsideEditKept, type NoteSaveResponse } from '@/services/notes-service'
import { contentHash } from '@/lib/content-hash'
import { useTabActionsOptional } from '@/contexts/tabs'

/** What a save's answer says of the outside edit it replaced (a note's, a journal day's). */
type SaveResult = Pick<NoteSaveResponse, 'success' | 'keptOutsideEdit' | 'keptReplacedHash'>

/** A note tab's view state that asks the page to open the note's version history once. */
export const VERSION_HISTORY_REQUEST_KEY = 'versionHistory'

/**
 * How long a note's `notes:outside-edit-kept` is still told after its last save, once the editor
 * shows another note: the write-back runs within `MAX_COOLDOWN` (5 s) of the body's last change
 * (`writeback/schedule.rs`), and a late writer of the replaced file is watched for `WATCH`
 * (10 s, `late_writes.rs`) after the write (#7749).
 */
export const KEPT_EVENT_WATCH_MS = 30_000

/**
 * An outside edit (an agent, another editor) that arrives while typing is not
 * saved yet stays out of the editor, and the typing's save then replaces it on
 * disk. The user is told once that save lands, with a way into version history,
 * when its answer says the core kept that edit's text as a version
 * (`keptReplacedHash`): a save sent before the editor heard of the edit can replace it
 * with none (#4110), or keep another text (#4137). A save that lands before the watcher reports an outside edit
 * leaves the editor no event to hold; the save's answer says so instead
 * (`keptOutsideEdit`). Typing the core holds and the file does
 * not yet wins there too, and the core says so (`notes:outside-edit-kept`): for the note shown,
 * and for one this editor saved within `KEPT_EVENT_WATCH_MS`, whose write-back may land after the
 * editor moved to another note or a journal day to another day (#7749). Held edits are kept
 * per note: the save the editor sends when it closes, or moves to another note, answers after
 * the next note's are held (#4088). That save answers after the editor moved on, so the toast
 * names the note, and its action opens that note's history: here while the editor shows it, else
 * in the note's tab. A journal day's tab is the journal, opened on that day: a note tab reads no
 * day (#7732).
 */
export function useReplacedOutsideEdit(
  noteId: string | undefined,
  title: string | undefined,
  showVersionHistory: () => void
): {
  /** The outside edit's body that unsaved typing kept out of the editor. */
  held: (noteId: string, content: string) => void
  /** An outside edit of the note is held: a save replaces text the editor never showed. */
  holds: (noteId: string) => boolean
  /** Hands over the note's held outside edit, and holds it no more. */
  take: (noteId: string) => string | undefined
  /**
   * The typing's save answered: tells the user when it replaced a different outside body and the
   * core kept that as a version, and answers whether it did.
   */
  saved: (noteId: string, content: string, result: SaveResult) => boolean
} {
  const { t } = useT('notes')
  const tabs = useTabActionsOptional()
  const heldRef = useRef(new Map<string, string>())
  const titlesRef = useRef(new Map<string, string>())
  const shownRef = useRef<string | undefined>(undefined)
  // The notes this editor saved lately, until their write-back settled: the core's event for one
  // the editor no longer shows is still the user's news (#7749). One listener serves them all.
  const watchedRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const stopListeningRef = useRef<(() => void) | null>(null)
  const showRef = useRef(showVersionHistory)
  const tabsRef = useRef(tabs)
  const tRef = useRef(t)
  useLayoutEffect(() => {
    showRef.current = showVersionHistory
    tabsRef.current = tabs
    tRef.current = t
    if (noteId && title) titlesRef.current.set(noteId, title)
  })
  useLayoutEffect(() => {
    shownRef.current = noteId
    return () => {
      shownRef.current = undefined
    }
  }, [noteId])

  const toastReplaced = useCallback((id: string): void => {
    const name = titlesRef.current.get(id)
    const showVersions = (): void => {
      if (shownRef.current === id) return showRef.current()
      const day = dateFromJournalId(id)
      const shown = { isPinned: false, isModified: false, isPreview: false, isDeleted: false }
      tabsRef.current?.openTab(
        day
          ? {
              type: 'journal',
              title: getI18n().getFixedT(null, 'journal')('title'),
              icon: 'book-open',
              path: '/journal',
              ...shown,
              viewState: { [JOURNAL_DATE_KEY]: day, [VERSION_HISTORY_REQUEST_KEY]: true }
            }
          : {
              type: 'note',
              title: name ?? '',
              icon: 'file-text',
              path: `/note/${id}`,
              entityId: id,
              ...shown,
              viewState: { [VERSION_HISTORY_REQUEST_KEY]: true }
            }
      )
    }
    // One toast per note: every editor of the note open (a note tab, its project's overview,
    // a canvas card) hears the core's event (#4088).
    toast(tRef.current('page.toast.outsideEditReplaced'), {
      id: `outside-edit-replaced:${id}`,
      ...(name && { description: name }),
      duration: 10_000,
      action: { label: tRef.current('page.toast.showVersions'), onClick: showVersions }
    })
  }, [])

  const listen = useCallback((): void => {
    stopListeningRef.current ??= onNoteOutsideEditKept(({ id }) => {
      if (id === shownRef.current || watchedRef.current.has(id)) toastReplaced(id)
    })
    // oxlint-disable-next-line react/memo-dependencies -- toastReplaced never changes; listed to satisfy hooks/exhaustive-deps
  }, [toastReplaced])
  // Stops listening once no note is shown or watched.
  const listenNoLonger = useCallback((): void => {
    if (shownRef.current !== undefined || watchedRef.current.size > 0) return
    stopListeningRef.current?.()
    stopListeningRef.current = null
  }, [])
  const watch = useCallback(
    (id: string): void => {
      const watched = watchedRef.current
      clearTimeout(watched.get(id))
      watched.set(
        id,
        setTimeout(() => {
          watched.delete(id)
          listenNoLonger()
        }, KEPT_EVENT_WATCH_MS)
      )
      listen()
    },
    [listen, listenNoLonger]
  )

  // Runs after the layout effect above: `shownRef` names the note shown now, or none once unmounted.
  useEffect(() => {
    if (noteId) listen()
    return listenNoLonger
  }, [noteId, listen, listenNoLonger])

  return useMemo(
    () => ({
      held: (id, content) => {
        heldRef.current.set(id, content)
      },
      holds: (id) => heldRef.current.has(id),
      take: (id) => {
        const held = heldRef.current.get(id)
        heldRef.current.delete(id)
        return held
      },
      saved: (id, content, result) => {
        // A failed save replaced nothing; the held edit waits for the save that lands.
        if (!result.success) return false
        watch(id)
        const held = heldRef.current.get(id)
        heldRef.current.delete(id)
        const kept = result.keptReplacedHash
        if (kept === undefined) return false
        // The outside edit the core kept had no event, so nothing here can name its text.
        const vouched =
          result.keptOutsideEdit === true ||
          (held !== undefined && held !== content && contentHash(held) === kept)
        if (!vouched) return false
        toastReplaced(id)
        return true
      }
    }),
    [toastReplaced, watch]
  )
}
