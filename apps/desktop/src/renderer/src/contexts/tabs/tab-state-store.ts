/**
 * Single-owner external store for `TabProvider` state and selective subscriptions.
 *
 * `dispatch` runs `tabReducer` synchronously so every reader (`getState`,
 * `useSyncExternalStore` selectors, child layout effects, and multi-dispatch
 * event handlers) observes the exact same committed state without tearing or a
 * one-commit lag.
 */

import { createContext, useContext, useSyncExternalStore } from 'react'
import type { TabAction, TabSystemState } from './types'

export interface ActiveTabIdentity {
  type: string
  entityId: string
  path: string
}

export function extractActiveTabIdentity(state: TabSystemState): ActiveTabIdentity | null {
  const group = state.tabGroups[state.activeGroupId]
  if (!group?.activeTabId) return null

  const activeTab = group.tabs.find((t) => t.id === group.activeTabId)
  if (!activeTab) return null

  return {
    type: activeTab.type,
    entityId: activeTab.entityId ?? '',
    path: activeTab.path ?? ''
  }
}

export function isSameActiveTabIdentity(
  a: ActiveTabIdentity | null,
  b: ActiveTabIdentity | null
): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return a.type === b.type && a.entityId === b.entityId && a.path === b.path
}

export interface TabStateStore {
  getState: () => TabSystemState
  dispatch: (action: TabAction) => void
  subscribe: (listener: () => void) => () => void
  getActiveTabIdentity: () => ActiveTabIdentity | null
  subscribeActiveTabIdentity: (listener: () => void) => () => void
}

export function createTabStateStore(
  initialState: TabSystemState,
  reducer: (state: TabSystemState, action: TabAction) => TabSystemState
): TabStateStore {
  let currentState = initialState
  let currentActiveIdentity = extractActiveTabIdentity(initialState)
  const stateListeners = new Set<() => void>()
  const activeIdentityListeners = new Set<() => void>()

  return {
    getState: () => currentState,
    dispatch: (action) => {
      const nextState = reducer(currentState, action)
      if (nextState === currentState) return
      currentState = nextState

      const nextIdentity = extractActiveTabIdentity(nextState)
      if (!isSameActiveTabIdentity(currentActiveIdentity, nextIdentity)) {
        currentActiveIdentity = nextIdentity
        for (const listener of activeIdentityListeners) {
          listener()
        }
      }

      for (const listener of stateListeners) {
        listener()
      }
    },
    subscribe: (listener) => {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    },
    getActiveTabIdentity: () => currentActiveIdentity,
    subscribeActiveTabIdentity: (listener) => {
      activeIdentityListeners.add(listener)
      return () => {
        activeIdentityListeners.delete(listener)
      }
    }
  }
}

/**
 * Stable external store context backing selective subscriptions
 * (`useActiveTabIdentity`, `useTabSelector`, `useTabSelectorOptional`).
 */
export const TabStateStoreContext = createContext<TabStateStore | null>(null)

const noopSubscribe = (): (() => void) => () => {}

/**
 * Subscribe to a narrow slice of `TabSystemState` when inside a `TabProvider`,
 * falling back to `fallback()` outside a provider (dialogs, previews, mocked tests).
 */
export function useTabSelectorOptional<T>(
  selector: (state: TabSystemState) => T,
  fallback: () => T
): T {
  const store = useContext(TabStateStoreContext)
  const subscribe = store ? store.subscribe : noopSubscribe
  return useSyncExternalStore(subscribe, () => (store ? selector(store.getState()) : fallback()))
}
