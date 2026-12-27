/**
 * Resolves the entities referenced by visible canvas cards into a live
 * title/status/dangling map.
 *
 * Fetch-on-visible with a small cache (C2): only the entities whose cards are
 * currently on screen are loaded, and each is loaded once. Live one-way IPC
 * events keep the cached state fresh — a note/task edited in its own tab
 * updates its card here with no polling. `get(id) === null` (or an archived
 * task/event) is the dangling signal.
 */

import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  notesService,
  onNoteUpdated,
  onNoteDeleted,
  onNoteRenamed,
  onNoteMoved,
  type FileMetadata
} from '@/services/notes-service'
import {
  tasksService,
  onTaskChange,
  onTaskUpdated,
  onTaskDeleted,
  onTaskCompleted,
  onProjectUpdated,
  onProjectDeleted
} from '@/services/tasks-service'
import { calendarService, onCalendarChanged } from '@/services/calendar-service'
import {
  onPdfHighlightChanged,
  pdfHighlightsService,
  type PdfHighlight,
  type PdfHighlightSourcePrivacyView
} from '@/services/pdf-highlights-service'
import { subscribeToEvents } from '@/services/tauri-event'
import { toMediaUrl, toMemryFileUrl } from '@/lib/memry-file-url'
import { shortCitationTitle } from '@/components/pdf-annotations/pdf-highlight-block-codec'
import { createLogger } from '@/lib/logger'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { entityKey, type CanvasCardRef } from './canvas-cards'
import type { CanvasEntityType } from '@memry/contracts/canvas-api'

const log = createLogger('SpatialCanvas')

export type CanvasEntityState =
  | { status: 'loading' }
  | { status: 'dangling' }
  | { status: 'pdf_highlight_excluded' }
  | { status: 'pdf_highlight_deleted'; page: number }
  | { status: 'pdf_highlight_missing' }
  | {
      status: 'ready'
      kind: 'note'
      title: string
      emoji: string | null
      iconColor?: string | null
      body: string
    }
  | { status: 'ready'; kind: 'task'; title: string; completed: boolean; dueDate: string | null }
  | {
      status: 'ready'
      kind: 'calendar_event'
      title: string
      startAt: string
      endAt: string | null
      isAllDay: boolean
    }
  | {
      status: 'ready'
      kind: 'project'
      title: string
      color: string
      description: string | null
      taskCount: number
      completedCount: number
      overdueCount: number
    }
  | {
      status: 'ready'
      kind: 'file'
      title: string
      fileType: FileMetadata['fileType']
      /** Vault-relative, so the card can say which folder the file lives in. */
      path: string
      absolutePath: string
      fileSize: number | null
    }
  | {
      status: 'ready'
      kind: 'pdf_highlight'
      title: string
      highlight: PdfHighlight
      privacy: PdfHighlightSourcePrivacyView
      pdfUrl: string | null
      pdfMissing: boolean
    }

export { entityKey }

type EntityMap = ReadonlyMap<string, CanvasEntityState>

type Action =
  | { type: 'set'; key: string; state: CanvasEntityState }
  | { type: 'prune'; keep: ReadonlySet<string> }

// oxlint-disable-next-line typescript/consistent-return -- the switch is exhaustive over the action/entity union, so every path returns
function reducer(state: EntityMap, action: Action): EntityMap {
  switch (action.type) {
    case 'set': {
      const existing = state.get(action.key)
      if (existing && shallowEqual(existing, action.state)) {
        return state
      }
      const next = new Map(state)
      next.set(action.key, action.state)
      return next
    }
    case 'prune': {
      let changed = false
      const next = new Map(state)
      for (const key of state.keys()) {
        if (!action.keep.has(key)) {
          next.delete(key)
          changed = true
        }
      }
      return changed ? next : state
    }
  }
}

function shallowEqual(a: CanvasEntityState, b: CanvasEntityState): boolean {
  if (
    a.status === 'ready' &&
    b.status === 'ready' &&
    a.kind === 'pdf_highlight' &&
    b.kind === 'pdf_highlight'
  ) {
    return (
      a.title === b.title &&
      a.privacy === b.privacy &&
      a.pdfUrl === b.pdfUrl &&
      a.pdfMissing === b.pdfMissing &&
      a.highlight.color === b.highlight.color &&
      a.highlight.quote === b.highlight.quote &&
      a.highlight.comment === b.highlight.comment &&
      a.highlight.page === b.highlight.page &&
      a.highlight.anchorState === b.highlight.anchorState &&
      a.highlight.modifiedAt === b.highlight.modifiedAt
    )
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.keys is string[]; keys come from a CanvasEntityState value
  const ak = Object.keys(a) as (keyof CanvasEntityState)[]
  const bk = Object.keys(b)
  if (ak.length !== bk.length) {
    return false
  }
  return ak.every(
    (key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]
  )
}

const DANGLING: CanvasEntityState = { status: 'dangling' }

async function resolveBackingPdfUrl(
  highlight: PdfHighlight
): Promise<{ pdfUrl: string | null; pdfMissing: boolean }> {
  try {
    if (highlight.sourceKind === 'file_note') {
      const file = await notesService.getFile(highlight.sourceId)
      if (!file) return { pdfUrl: null, pdfMissing: true }
      return { pdfUrl: toMediaUrl(toMemryFileUrl(file.absolutePath)), pdfMissing: false }
    }
    if (!highlight.ownerNoteId) return { pdfUrl: null, pdfMissing: true }
    const resolved = await notesService
      .resolveAttachment(highlight.ownerNoteId, highlight.sourceId)
      .catch(() => null)
    if (!resolved?.exists) return { pdfUrl: null, pdfMissing: true }
    return { pdfUrl: toMediaUrl(toMemryFileUrl(resolved.absolutePath)), pdfMissing: false }
  } catch {
    return { pdfUrl: null, pdfMissing: true }
  }
}

// oxlint-disable-next-line typescript/consistent-return -- the switch is exhaustive over the action/entity union, so every path returns
async function loadEntity(
  entityType: CanvasEntityType,
  entityId: string
): Promise<CanvasEntityState> {
  switch (entityType) {
    case 'note': {
      const note = await notesService.get(entityId)
      if (!note) return DANGLING
      return {
        status: 'ready',
        kind: 'note',
        title: note.title,
        emoji: note.emoji ?? null,
        iconColor: note.iconColor ?? null,
        body: note.content
      }
    }
    case 'task': {
      const task = await tasksService.get(entityId)
      if (!task || task.archivedAt) return DANGLING
      return {
        status: 'ready',
        kind: 'task',
        title: task.title,
        completed: task.completedAt !== null,
        dueDate: task.dueDate
      }
    }
    case 'calendar_event': {
      const event = await calendarService.getEvent(entityId)
      if (!event || event.archivedAt) return DANGLING
      return {
        status: 'ready',
        kind: 'calendar_event',
        title: event.title,
        startAt: event.startAt,
        endAt: event.endAt,
        isAllDay: event.isAllDay
      }
    }
    case 'project': {
      // The list is the one read that carries task counts; projects are few, so
      // reading all of them to find one costs less than a second round trip.
      const { projects } = await tasksService.listProjects()
      const project = projects.find((candidate) => candidate.id === entityId)
      if (!project || project.archivedAt) return DANGLING
      return {
        status: 'ready',
        kind: 'project',
        title: project.name,
        color: project.color,
        description: project.description,
        taskCount: project.taskCount,
        completedCount: project.completedCount,
        overdueCount: project.overdueCount
      }
    }
    case 'file': {
      const file = await notesService.getFile(entityId)
      if (!file) return DANGLING
      return {
        status: 'ready',
        kind: 'file',
        title: file.title,
        fileType: file.fileType,
        path: file.path,
        absolutePath: file.absolutePath,
        fileSize: file.fileSize
      }
    }
    case 'pdf_highlight': {
      const ref = await pdfHighlightsService.resolveReference(entityId)
      if (ref.status === 'excluded') return { status: 'pdf_highlight_excluded' }
      if (ref.status === 'deleted') return { status: 'pdf_highlight_deleted', page: ref.page }
      if (ref.status === 'notFound') return { status: 'pdf_highlight_missing' }
      const { pdfUrl, pdfMissing } = await resolveBackingPdfUrl(ref.highlight)
      return {
        status: 'ready',
        kind: 'pdf_highlight',
        title: shortCitationTitle(ref.highlight.sourceFilename),
        highlight: ref.highlight,
        privacy: ref.privacy,
        pdfUrl,
        pdfMissing
      }
    }
  }
}

export function useCanvasEntities(visibleRefs: readonly CanvasCardRef[]): EntityMap {
  const [entities, dispatch] = useReducer(
    reducer,
    undefined,
    () => new Map<string, CanvasEntityState>()
  )

  // Distinct (type, id) pairs currently visible, and a stable signature for the
  // effect. The effect keys off the signature only (not the map identity) so a
  // `loading` dispatch re-render doesn't re-run it and cancel in-flight loads.
  const wanted = useMemo(() => {
    const map = new Map<string, { entityType: CanvasEntityType; entityId: string }>()
    for (const ref of visibleRefs) {
      map.set(entityKey(ref.entityType, ref.entityId), {
        entityType: ref.entityType,
        entityId: ref.entityId
      })
    }
    return map
  }, [visibleRefs])
  const wantedSignature = useMemo(() => Array.from(wanted.keys()).toSorted().join('|'), [wanted])
  const wantedRef = useRef(wanted)
  // Notes and files are read only once the note listeners are live: a note changed between a
  // read and its listener going live sent its event to nobody, and reading again to cover that
  // would open every note twice (`notes_get` counts one `note_opened` per read).
  const [listening, setListening] = useState(false)
  // Declared before the load effect so it runs first and the load effect reads
  // the fresh map (effects fire in declaration order).
  useEffect(() => {
    wantedRef.current = wanted
  }, [wanted])

  // Everything currently loaded/loading, so events can target only live cards.
  const loadedRef = useRef<Set<string>>(new Set())
  // Cancellation is per-hook, not per-effect: an effect re-run for a changed
  // visible set must not cancel a still-wanted load (dispatch is gated on the
  // key still being in loadedRef, which prune removes).
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!listening) return
    const current = wantedRef.current
    const keep = new Set(current.keys())
    dispatch({ type: 'prune', keep })
    for (const key of loadedRef.current) {
      if (!keep.has(key)) {
        loadedRef.current.delete(key)
      }
    }

    for (const [key, ref] of current) {
      if (loadedRef.current.has(key)) {
        continue
      }
      loadedRef.current.add(key)
      dispatch({ type: 'set', key, state: { status: 'loading' } })
      void loadEntity(ref.entityType, ref.entityId)
        .then((state) => {
          if (mountedRef.current && loadedRef.current.has(key)) {
            dispatch({ type: 'set', key, state })
          }
        })
        .catch((err: unknown) => {
          if (mountedRef.current && loadedRef.current.has(key)) {
            log.error('Failed to load canvas card entity', err)
            dispatch({ type: 'set', key, state: { status: 'dangling' } })
          }
        })
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- dependency is an intentional re-run trigger (token/identity), not read by the effect
  }, [wantedSignature, listening])

  // Live updates. Refetch (or apply payload) only for entities we hold.
  useEffect(() => {
    const has = (key: string): boolean => loadedRef.current.has(key)
    const refresh = (entityType: CanvasEntityType, entityId: string): void => {
      const key = entityKey(entityType, entityId)
      if (!has(key)) {
        return
      }
      void loadEntity(entityType, entityId)
        .then((state) => dispatch({ type: 'set', key, state }))
        .catch((err: unknown) => {
          log.error('Failed to refresh canvas card entity', err)
          trackRendererError('canvas_card_refresh', err)
          dispatch({ type: 'set', key, state: { status: 'dangling' } })
        })
    }

    const markDangling = (entityType: CanvasEntityType, entityId: string): void => {
      const key = entityKey(entityType, entityId)
      if (has(key)) dispatch({ type: 'set', key, state: DANGLING })
    }
    // A project card shows task counts, and a task event does not say which
    // project it moved counts in (a delete carries only the task id), so every
    // held project card rereads.
    const refreshProjects = (): void => {
      for (const ref of wantedRef.current.values()) {
        if (ref.entityType === 'project') refresh('project', ref.entityId)
      }
    }
    // Notes and filed files share one id space and one event stream; `refresh`
    // only rereads the kind a card actually holds.
    const refreshNoteOrFile = (id: string): void => {
      refresh('note', id)
      refresh('file', id)
    }
    const refreshAllPdfHighlights = (): void => {
      for (const ref of wantedRef.current.values()) {
        if (ref.entityType === 'pdf_highlight') refresh('pdf_highlight', ref.entityId)
      }
    }

    const unsubscribes = [
      subscribeToEvents(
        [
          (live) => onNoteUpdated((event) => refreshNoteOrFile(event.id), live),
          (live) => onNoteRenamed((event) => refreshNoteOrFile(event.id), live),
          (live) => onNoteMoved((event) => refresh('file', event.id), live),
          (live) =>
            onNoteDeleted((event) => {
              markDangling('note', event.id)
              markDangling('file', event.id)
              refreshAllPdfHighlights()
            }, live)
        ],
        () => setListening(true)
      ),
      onPdfHighlightChanged((event) => {
        if (
          !event.highlightId ||
          event.reason === 'privacy_changed' ||
          event.reason === 'synced' ||
          event.reason === 'reconciled'
        ) {
          refreshAllPdfHighlights()
        } else {
          refresh('pdf_highlight', event.highlightId)
        }
      }),
      onTaskChange(['created', 'moved'], refreshProjects),
      onTaskUpdated((event) => {
        refresh('task', event.id)
        refreshProjects()
      }),
      onTaskCompleted((event) => {
        refresh('task', event.id)
        refreshProjects()
      }),
      onTaskDeleted((event) => {
        markDangling('task', event.id)
        refreshProjects()
      }),
      onProjectUpdated((event) => refresh('project', event.id)),
      onProjectDeleted((event) => markDangling('project', event.id)),
      onCalendarChanged((event) => {
        if (event.entityType === 'calendar_event') {
          refresh('calendar_event', event.id)
        }
      })
    ]
    return () => {
      unsubscribes.forEach((unsubscribe) => unsubscribe())
    }
  }, [])

  return entities
}
