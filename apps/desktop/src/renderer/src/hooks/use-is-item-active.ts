/**
 * Optimized hook for checking if a sidebar item is active.
 *
 * Subscribes only to the active tab's identity (`type`, `entityId`, `path`)
 * via `useActiveTabIdentity` so `setTabModified`, title updates, `viewState`
 * saves, and background-tab changes never re-render sidebar highlight callers.
 */

import { useCallback, useRef } from 'react'
import { useActiveTabIdentity, type ActiveTabIdentity } from '@/contexts/tabs'
import { SINGLETON_TAB_TYPES } from '@/contexts/tabs/types'
import type { SidebarItem } from '@/contexts/tabs/types'

/**
 * Returns a stable callback that checks whether a sidebar item matches the
 * active tab in the active group. Re-renders the caller only when the active
 * tab identity changes.
 */
export const useIsItemActive = () => {
  const activeTabIdentity = useActiveTabIdentity()

  // Store identity in ref for stable callback access. Written during render,
  // not in an effect: callers invoke isActiveItem while rendering, and an
  // effect-synced ref still held the previous tab on the render that follows a
  // tab switch, so the rail only highlighted the new page one render later.
  const identityRef = useRef<ActiveTabIdentity | null>(activeTabIdentity)
  // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
  identityRef.current = activeTabIdentity

  const isActiveItem = useCallback((item: SidebarItem): boolean => {
    const identity = identityRef.current
    if (!identity) return false

    // For singletons (inbox, journal, tasks), match by type only
    if (SINGLETON_TAB_TYPES.includes(item.type)) {
      return identity.type === item.type
    }

    // For content items (notes, files), match by entityId
    if (item.entityId) {
      return identity.entityId === item.entityId
    }

    // Fallback to path match
    return identity.path === (item.path ?? '')
  }, [])

  return isActiveItem
}

export default useIsItemActive
