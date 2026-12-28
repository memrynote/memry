/**
 * Resolves the entities referenced by visible canvas cards into a live
 * title/status/dangling map.
 *
 * Fetch-on-visible backed by a bounded LRU cache + in-flight deduplicator
 * (`canvas-entity-cache.ts`): only visible cards stay in this hook's returned
 * map, while recently loaded entities remain cached across pan-out and tab
 * switches and stay fresh via single-owner live Tauri event listeners.
 */

import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createLogger } from '@/lib/logger'
import { entityKey, type CanvasCardRef } from './canvas-cards'
import {
  DANGLING,
  getCachedCanvasEntity,
  getCanvasEntityFetchToken,
  isCanvasEntityFetchTokenCurrent,
  isNoteEntityListenerReady,
  loadCanvasEntity,
  onNoteEntityListenerReady,
  shallowEqualEntityState,
  subscribeCanvasEntityCache,
  type CanvasEntityState
} from './canvas-entity-cache'
import type { CanvasEntityType } from '@memry/contracts/canvas-api'

const log = createLogger('SpatialCanvas')

export type { CanvasEntityState }
export { entityKey }

type EntityMap = ReadonlyMap<string, CanvasEntityState>
type EntityEntry = readonly [string, CanvasEntityState]

type Action =
  | { type: 'setMany'; entries: readonly EntityEntry[] }
  | { type: 'pruneAndSeed'; keep: ReadonlySet<string>; entries: readonly EntityEntry[] }

function applyEntries(base: EntityMap, entries: readonly EntityEntry[]): EntityMap {
  let next: Map<string, CanvasEntityState> | null = null
  for (const [key, value] of entries) {
    const existing = (next ?? base).get(key)
    if (existing && shallowEqualEntityState(existing, value)) {
      continue
    }
    next ??= new Map(base)
    next.set(key, value)
  }
  return next ?? base
}

// oxlint-disable-next-line typescript/consistent-return -- the switch is exhaustive over the action union
function reducer(state: EntityMap, action: Action): EntityMap {
  switch (action.type) {
    case 'setMany':
      return applyEntries(state, action.entries)
    case 'pruneAndSeed': {
      let next: Map<string, CanvasEntityState> | null = null
      for (const key of state.keys()) {
        if (!action.keep.has(key)) {
          next ??= new Map(state)
          next.delete(key)
        }
      }
      const afterPrune = next ?? state
      return applyEntries(afterPrune, action.entries)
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
  // Notes and files are read only once the shared note listeners are live: a
  // note changed between a read and its listener going live sent its event to
  // nobody, and reading again would count `note_opened` twice.
  const [listening, setListening] = useState<boolean>(() => isNoteEntityListenerReady())
  useEffect(() => {
    wantedRef.current = wanted
  }, [wanted])

  const loadedRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)
  useEffect(() => {
    const loaded = loadedRef.current
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // Clear held keys on unmount or `<Activity>` hide so a subsequent reveal
      // re-seeds from the cache or refetches keys invalidated while hidden.
      loaded.clear()
    }
  }, [])

  // Subscribe once to the shared entity cache so live updates push into this hook.
  useEffect(() => {
    const unsubReady = onNoteEntityListenerReady(() => {
      if (mountedRef.current) setListening(true)
    })
    const unsubCache = subscribeCanvasEntityCache({
      heldKeys: () => loadedRef.current,
      onUpdate: (updates) => {
        if (!mountedRef.current) return
        const relevant = updates.filter(([key]) => loadedRef.current.has(key))
        if (relevant.length > 0) {
          dispatch({ type: 'setMany', entries: relevant })
        }
      }
    })
    return () => {
      unsubReady()
      unsubCache()
    }
  }, [])

  useEffect(() => {
    if (!listening) return
    const current = wantedRef.current
    const keep = new Set(current.keys())

    for (const key of loadedRef.current) {
      if (!keep.has(key)) {
        loadedRef.current.delete(key)
      }
    }

    const immediateEntries: EntityEntry[] = []
    const toFetch: Array<{ key: string; entityType: CanvasEntityType; entityId: string }> = []

    for (const [key, ref] of current) {
      if (loadedRef.current.has(key)) {
        continue
      }
      loadedRef.current.add(key)
      const cached = getCachedCanvasEntity(key)
      if (cached) {
        immediateEntries.push([key, cached])
      } else {
        immediateEntries.push([key, { status: 'loading' }])
        toFetch.push({ key, entityType: ref.entityType, entityId: ref.entityId })
      }
    }

    // One batched prune + cache-hit/loading commit instead of N dispatches.
    dispatch({ type: 'pruneAndSeed', keep, entries: immediateEntries })

    if (toFetch.length === 0) return

    // Fetch missing entities in parallel and commit only still-current results
    // in one batch, re-checking each key's fetch token at commit time so a key
    // invalidated while a slower sibling was still in flight cannot revert.
    void Promise.all(
      toFetch.map(
        async ({
          key,
          entityType,
          entityId
        }): Promise<{
          entry: EntityEntry
          token: ReturnType<typeof getCanvasEntityFetchToken>
        } | null> => {
          const token = getCanvasEntityFetchToken(key)
          try {
            const state = await loadCanvasEntity(entityType, entityId)
            return isCanvasEntityFetchTokenCurrent(key, token)
              ? { entry: [key, state], token }
              : null
          } catch (err: unknown) {
            if (!isCanvasEntityFetchTokenCurrent(key, token)) return null
            log.error('Failed to load canvas card entity', err)
            return { entry: [key, DANGLING], token }
          }
        }
      )
    ).then((resolved) => {
      if (!mountedRef.current) return
      const liveEntries: EntityEntry[] = []
      for (const item of resolved) {
        if (
          item &&
          loadedRef.current.has(item.entry[0]) &&
          isCanvasEntityFetchTokenCurrent(item.entry[0], item.token)
        ) {
          liveEntries.push(item.entry)
        }
      }
      if (liveEntries.length > 0) {
        dispatch({ type: 'setMany', entries: liveEntries })
      }
    })
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- dependency is an intentional re-run trigger (token/identity), not read by the effect
  }, [wantedSignature, listening])

  return entities
}
