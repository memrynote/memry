/**
 * Tab-scoped view state
 *
 * A `useState`-like API whose value lives in the owning tab's `viewState`, so it
 * survives a tab switch (which keeps the page instance alive but swaps its tab)
 * and a session restore.
 *
 * Keyed off `useTabIdentity`, not `useActiveTab`: the latter returns the
 * GLOBALLY active tab and would read/write the wrong tab for a page rendered in
 * the inactive pane of a split view.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTabActionsOptional } from '@/contexts/tabs'
import { useTabSelectorOptional } from '@/contexts/tabs/tab-state-store'
import { useTabIdentity } from '@/contexts/tabs/tab-identity'
import { createLogger } from '@/lib/logger'

const log = createLogger('Hook:TabViewState')

/**
 * Joins alias keys into one stable dependency token. NUL cannot occur in a
 * viewState key, and writing it as an escape keeps this file text: a literal
 * NUL byte makes git treat the source as binary, so it shows no diff in review.
 */
const ALIAS_SEPARATOR = '\u0000'

export interface UseTabViewStateOptions<T> {
  /** Key inside the tab's `viewState` record. */
  key: string
  /**
   * Older names for the same value, most recent first. Read as a fallback when
   * `key` is absent, and written alongside `key`, so a session written by this
   * build still restores on a build that only knows the old name.
   */
  aliasKeys?: string[]
  /** Value used when nothing is stored, or when the stored value fails to parse. */
  defaultValue: T
  /**
   * Validates/narrows the persisted value. Persisted tab state can have been
   * written by an older app version, so this must be total: return `undefined`
   * (or throw — a throw is caught) to reject the stored value and fall back to
   * `defaultValue`.
   */
  parse: (raw: unknown) => T | undefined
}

export type TabViewStateSetter<T> = (next: T | ((previous: T) => T)) => void

export function useTabViewState<T>({
  key,
  aliasKeys,
  defaultValue,
  parse
}: UseTabViewStateOptions<T>): [T, TabViewStateSetter<T>] {
  const identity = useTabIdentity()
  const actions = useTabActionsOptional()
  const dispatch = actions?.dispatch
  const getTab = actions?.getTab

  // `read()` is only ever called synchronously during render (the initial
  // `useState` seed below, and the re-seed-on-identity-change check further
  // down), so it can close over `identity`/`parse`/`defaultValue` directly —
  // no "latest ref" indirection needed, unlike `identityRef` below, which
  // `setTabViewState` reads from an event handler that can run long after the
  // render that created its closure.
  const identityRef = useRef(identity)
  useLayoutEffect(() => {
    identityRef.current = identity
  })

  // Joined so a fresh array literal on every render does not re-run the effects
  // that depend on `read`.
  const aliasToken = aliasKeys?.join(ALIAS_SEPARATOR) ?? ''

  // The tab's stored value for this key, as written: by this hook, or by an
  // `openTab` that merged view state into a tab that is already open.
  // Subscribed narrowly via `useTabSelectorOptional` so merging a key into an
  // already-active tab (such as `findRequest`, `headingText`, or
  // `versionHistory`) wakes this hook immediately while unrelated mutations
  // (`setTabModified`, title, scroll, other tabs) keep `Object.is` true and
  // trigger zero re-renders.
  const stored = useTabSelectorOptional(
    (state) => {
      if (!identity) return undefined
      const viewState = state.tabGroups[identity.groupId]?.tabs.find(
        (t) => t.id === identity.tabId
      )?.viewState
      if (!viewState) return undefined
      if (aliasToken === '') return viewState[key]
      for (const name of [key, ...aliasToken.split(ALIAS_SEPARATOR)]) {
        if (viewState[name] !== undefined) return viewState[name]
      }
      return undefined
    },
    () => {
      if (!identity) return undefined
      const viewState = getTab?.(identity.tabId, identity.groupId)?.viewState
      if (!viewState) return undefined
      if (aliasToken === '') return viewState[key]
      for (const name of [key, ...aliasToken.split(ALIAS_SEPARATOR)]) {
        if (viewState[name] !== undefined) return viewState[name]
      }
      return undefined
    }
  )

  const read = useCallback((): T => {
    if (!identity) return defaultValue

    const savedViewState = getTab?.(identity.tabId, identity.groupId)?.viewState
    const candidateNames = aliasToken === '' ? [key] : [key, ...aliasToken.split(ALIAS_SEPARATOR)]

    for (const name of candidateNames) {
      const raw = savedViewState?.[name]
      if (raw === undefined) continue
      try {
        const parsed = parse(raw)
        if (parsed !== undefined) return parsed
      } catch (err) {
        // Diagnostic only — a rejected view-state value is never surfaced to the
        // user, the hook just falls back to the default.
        log.warn('discarding unparseable tab view state', { key: name, error: String(err) })
      }
    }
    return defaultValue
  }, [identity, getTab, key, aliasToken, parse, defaultValue])

  const [value, setValue] = useState<T>(read)
  const valueRef = useRef(value)

  // Re-seed when the tab this component is rendered for changes. `TabContent`
  // reuses its page instance across a tab switch, so without this the new tab
  // would inherit the previous tab's state. Adjusted directly during render
  // (not in an effect), per
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes.
  // Also re-seed when the stored value changes under a mounted page: opening a
  // task from Home merges `openTaskId` into the Tasks tab that is already open.
  // `getTab` reads a ref the provider syncs in an effect, so `stored` lags one
  // commit: a render triggered by a write still sees this hook's PREVIOUS write.
  // Writes not yet seen in `stored` are queued, and a `stored` that matches one
  // is that write arriving late, not an outside change; re-seeding from it
  // would revert the value the user just picked.
  const identityKey = identity ? `${identity.groupId}:${identity.tabId}` : ''
  const [seededFor, setSeededFor] = useState(identityKey)
  const [seenStored, setSeenStored] = useState(stored)
  const unseenWritesRef = useRef<unknown[]>([])
  if (seededFor !== identityKey) {
    setSeededFor(identityKey)
    setSeenStored(stored)
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    unseenWritesRef.current = []
    const seeded = read()
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    valueRef.current = seeded
    setValue(seeded)
  } else if (seenStored !== stored) {
    setSeenStored(stored)
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    const echoed = unseenWritesRef.current.indexOf(stored)
    if (echoed >= 0) {
      // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
      unseenWritesRef.current = unseenWritesRef.current.slice(echoed + 1)
    } else {
      // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
      unseenWritesRef.current = []
      const seeded = read()
      // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
      valueRef.current = seeded
      setValue(seeded)
    }
  }

  const setTabViewState = useCallback<TabViewStateSetter<T>>(
    (next) => {
      const resolved =
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- T may itself be a function type; typeof check cannot narrow the updater generically
        typeof next === 'function' ? (next as (previous: T) => T)(valueRef.current) : next
      valueRef.current = resolved
      setValue(resolved)

      const current = identityRef.current
      if (!current || !dispatch) return
      unseenWritesRef.current.push(resolved)
      const nextViewState: Record<string, unknown> = { [key]: resolved }
      if (aliasToken !== '') {
        for (const alias of aliasToken.split(ALIAS_SEPARATOR)) nextViewState[alias] = resolved
      }
      dispatch({
        type: 'SAVE_TAB_STATE',
        payload: {
          tabId: current.tabId,
          groupId: current.groupId,
          viewState: nextViewState
        }
      })
    },
    [dispatch, key, aliasToken]
  )

  return [value, setTabViewState]
}
