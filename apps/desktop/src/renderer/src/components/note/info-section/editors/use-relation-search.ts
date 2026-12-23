import { useEffect, useState } from 'react'
import type { CalendarEventSearchItem } from '@memry/contracts/calendar-api'
import { encodeExternalEventRelationId, type RelationKind } from '@memry/contracts/relation-uri'
import { notesService } from '@/services/notes-service'
import { journalDayOf } from '@/lib/journal-link-days'
import { calendarService } from '@/services/calendar-service'
import { canvasService } from '@/services/canvas-service'
import { searchService } from '@/services/search-service'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'

const log = createLogger('RelationPicker')

// Mirrors the canvas add-card picker's debounce (use-canvas-add-search.ts):
// long enough to coalesce a burst of keystrokes into one request pair, short
// enough that the wait is imperceptible.
const SEARCH_DEBOUNCE_MS = 150

export interface RelationSearchResult {
  id: string
  title: string
  /** Overrides the group's kind: the events group mixes native and external events. */
  kind?: RelationKind
  /** Note or canvas custom icon/emoji, if set. */
  icon?: string | null
  /** Background color id for the icon badge, if set. */
  iconColor?: string | null
  /** Events only. A recurring event's occurrences share a title, so the picker shows the date. */
  startAt?: string
  /** Journals only: a day nobody has written yet, offered as a ghost. */
  unwritten?: boolean
}

export interface RelationSearchState {
  notes: RelationSearchResult[]
  tasks: RelationSearchResult[]
  events: RelationSearchResult[]
  canvases: RelationSearchResult[]
  /** `id` is the entry's local ISO date — a journal's identity is its day. */
  journals: RelationSearchResult[]
  loading: boolean
}

/** Canvases a single query can offer. Matches the picker's other groups. */
const CANVAS_RESULT_LIMIT = 10

/**
 * Reuses the same two search channels as the canvas add-card picker
 * (searchService.quick + calendarService.searchEvents) rather than adding a
 * new IPC channel. Journal entries ride the same quick-search response — it has
 * always returned them, the relation picker simply dropped them on the floor.
 * Canvases have no FTS index, so they come from `canvasService.list()` filtered
 * on the title in the renderer; the list is the same one the sidebar renders,
 * so it is small and already warm. Unlike the canvas picker, notes are NOT restricted to
 * markdown: a relation can point at a filed file too (`note_cache` rows
 * discriminated by fileType), so "Notes & Files" is one merged group fed by
 * every `type: 'note'` hit, whatever its fileType.
 */
export function useRelationSearch(query: string): RelationSearchState {
  const [notes, setNotes] = useState<RelationSearchResult[]>([])
  const [tasks, setTasks] = useState<RelationSearchResult[]>([])
  const [events, setEvents] = useState<RelationSearchResult[]>([])
  const [canvases, setCanvases] = useState<RelationSearchResult[]>([])
  const [journals, setJournals] = useState<RelationSearchResult[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed === '') {
      // oxlint-disable-next-line react/set-state-in-effect -- synchronizes local state with an external source (IPC fetch / layout measurement) on this trigger
      setNotes([])
      setTasks([])
      setEvents([])
      setCanvases([])
      setJournals([])
      setLoading(false)
      return undefined
    }

    setLoading(true)
    let cancelled = false
    const timer = setTimeout(() => {
      // A date names its journal day whether or not anything was written that
      // day, and full-text search finds neither an empty day nor one whose
      // text never mentions its own date. So the day is looked up by title and
      // always leads the journal group.
      const day = journalDayOf(trimmed)
      // Settled independently: one source failing must not blank the other.
      const searching = Promise.all([
        searchService.quick(trimmed),
        day ? notesService.resolveByTitle(day) : null
      ]).then(
        // oxlint-disable-next-line promise/always-return -- side-effect handler; the promise only signals settlement to Promise.all
        ([response, dayMatch]) => {
          if (cancelled) return
          setNotes(
            response.results.flatMap((r) =>
              r.metadata.type === 'note'
                ? [
                    {
                      id: r.id,
                      title: r.title,
                      icon: r.metadata.emoji ?? null,
                      iconColor: r.metadata.iconColor ?? null
                    }
                  ]
                : []
            )
          )
          setTasks(
            response.results
              .filter((r) => r.metadata.type === 'task')
              .map((r) => ({ id: r.id, title: r.title }))
          )
          const found = response.results.flatMap((r) =>
            r.metadata.type === 'journal' && r.metadata.date !== day
              ? [{ id: r.metadata.date, title: r.title || r.metadata.date }]
              : []
          )
          const written = day !== null && dayMatch?.journalDate === day
          setJournals(
            day
              ? [{ id: day, title: day, ...(written ? {} : { unwritten: true }) }, ...found]
              : found
          )
        },
        (err: unknown) => {
          if (cancelled) return
          log.error('Note/task/journal search failed:', extractErrorMessage(err))
          setNotes([])
          setTasks([])
          setJournals([])
        }
      )
      const searchingEvents = calendarService
        .searchEvents({ query: trimmed, includeExternal: true })
        .then(
          // oxlint-disable-next-line promise/always-return -- side-effect handler; the promise only signals settlement to Promise.all
          (response: { events: CalendarEventSearchItem[] }) => {
            if (cancelled) return
            setEvents(
              response.events.map((e) =>
                e.kind === 'external_event'
                  ? {
                      id: encodeExternalEventRelationId(e.id),
                      title: e.title,
                      kind: 'external-event' as const,
                      startAt: e.startAt
                    }
                  : { id: e.id, title: e.title, startAt: e.startAt }
              )
            )
          },
          (err: unknown) => {
            if (cancelled) return
            log.error('Event search failed:', extractErrorMessage(err))
            setEvents([])
          }
        )
      const lowered = trimmed.toLowerCase()
      // Wrapped rather than called bare: the window-api forwarder throws
      // SYNCHRONOUSLY when the canvas bridge is not on `window.api` yet, and a
      // synchronous throw here would escape the rejection handler below and
      // surface as an unhandled error instead of an empty canvas group.
      const searchingCanvases = Promise.resolve()
        .then(() => canvasService.list())
        .then(
          // oxlint-disable-next-line promise/always-return -- side-effect handler; the promise only signals settlement to Promise.all
          (response) => {
            if (cancelled) return
            setCanvases(
              response.canvases
                .filter((c) => (c.title ?? '').toLowerCase().includes(lowered))
                .slice(0, CANVAS_RESULT_LIMIT)
                .map((c) => ({
                  id: c.id,
                  title: c.title ?? '',
                  icon: c.icon ?? null,
                  iconColor: c.iconColor ?? null
                }))
            )
          },
          (err: unknown) => {
            if (cancelled) return
            log.error('Canvas search failed:', extractErrorMessage(err))
            setCanvases([])
          }
        )
      void Promise.all([searching, searchingEvents, searchingCanvases]).then(() => {
        if (!cancelled) setLoading(false)
      })
    }, SEARCH_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  return { notes, tasks, events, canvases, journals, loading }
}
