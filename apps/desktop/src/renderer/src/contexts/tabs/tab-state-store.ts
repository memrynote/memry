/**
 * External store backing selective tab-state subscriptions.
 *
 * `TabProvider` commits new reducer states into one stable store instance in
 * `useLayoutEffect`. Callers that only need active-item identity (sidebar
 * highlight) or a single primitive slice (such as a tab's view-state key)
 * subscribe via `useSyncExternalStore` and skip re-renders on unrelated tab
 * mutations (`setTabModified`, title edits, scroll saves, other-pane churn).
 */

import type { TabSystemState } from './types'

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
  subscribe: (listener: () => void) => () => void
  getActiveTabIdentity: () => ActiveTabIdentity | null
  subscribeActiveTabIdentity: (listener: () => void) => () => void
  commit: (nextState: TabSystemState) => void
}

export function createTabStateStore(initialState: TabSystemState): TabStateStore {
  let currentState = initialState
  let currentActiveIdentity = extractActiveTabIdentity(initialState)
  const stateListeners = new Set<() => void>()
  const activeIdentityListeners = new Set<() => void>()

  return {
    getState: () => currentState,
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
    },
    commit: (nextState) => {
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
    }
  }
}
