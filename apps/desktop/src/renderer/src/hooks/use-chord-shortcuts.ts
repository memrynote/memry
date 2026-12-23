/**
 * Chord Shortcuts Hook
 * The pane actions of the two-key sequences after ⌘K (e.g., ⌘K ⌘→). The keys reach
 * them through the command dispatcher (`pane-chord.ts`).
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useTabs } from '@/contexts/tabs'
import { calculateGroupPositions, type GroupPosition } from './use-pane-navigation'
import { isPaneChordPending, registerPaneChordRunner, subscribePaneChord } from './pane-chord'
import { createLogger } from '@/lib/logger'

const log = createLogger('Hook:ChordShortcuts')

/**
 * Hook to handle two-key chord shortcuts (e.g., ⌘K ⌘→)
 * @returns Whether chord is currently active
 */
export const useChordShortcuts = (): boolean => {
  const { state, dispatch } = useTabs()
  const isActive = useSyncExternalStore(subscribePaneChord, isPaneChordPending)

  /**
   * Move active tab from current group to the adjacent group (wraps).
   * direction: +1 for next group, -1 for previous group.
   */
  const moveActiveTabToAdjacentGroup = useCallback(
    (direction: 1 | -1) => {
      const groupIds = Object.keys(state.tabGroups)
      if (groupIds.length < 2) return

      const fromGroupId = state.activeGroupId
      const fromGroup = state.tabGroups[fromGroupId]
      if (!fromGroup?.activeTabId) return

      const currentIndex = groupIds.indexOf(fromGroupId)
      if (currentIndex === -1) return

      const nextIndex = (currentIndex + direction + groupIds.length) % groupIds.length
      const toGroupId = groupIds[nextIndex]
      const toGroup = state.tabGroups[toGroupId]
      if (!toGroup) return

      dispatch({
        type: 'MOVE_TAB',
        payload: {
          tabId: fromGroup.activeTabId,
          fromGroupId,
          toGroupId,
          toIndex: toGroup.tabs.length
        }
      })
    },
    [state.tabGroups, state.activeGroupId, dispatch]
  )

  /**
   * Focus pane in specified direction
   */
  const focusPaneInDirection = useCallback(
    (direction: 'left' | 'right' | 'up' | 'down') => {
      const groupPositions: Record<string, GroupPosition> = calculateGroupPositions(state.layout)
      const currentPosition = groupPositions[state.activeGroupId]

      if (!currentPosition) return

      let targetGroupId: string | null = null
      let minDistance = Infinity

      const entries = Object.entries(groupPositions)
      for (const [groupId, position] of entries) {
        if (groupId === state.activeGroupId) continue

        let isInDirection = false
        let distance = 0

        switch (direction) {
          case 'left':
            isInDirection = position.centerX < currentPosition.centerX
            distance = currentPosition.centerX - position.centerX
            break
          case 'right':
            isInDirection = position.centerX > currentPosition.centerX
            distance = position.centerX - currentPosition.centerX
            break
          case 'up':
            isInDirection = position.centerY < currentPosition.centerY
            distance = currentPosition.centerY - position.centerY
            break
          case 'down':
            isInDirection = position.centerY > currentPosition.centerY
            distance = position.centerY - currentPosition.centerY
            break
        }

        if (isInDirection && distance < minDistance) {
          minDistance = distance
          targetGroupId = groupId
        }
      }

      if (targetGroupId) {
        dispatch({
          type: 'SET_ACTIVE_GROUP',
          payload: { groupId: targetGroupId }
        })
      }
    },
    [state.layout, state.activeGroupId, dispatch]
  )

  /**
   * Run the pane action for the key after ⌘K. False when the key is no pane chord,
   * so ⌘K falls through to what it means alone.
   */
  const runChordKey = (key: string, withShift: boolean): boolean => {
    const groupIds = Object.keys(state.tabGroups)
    const currentIndex = groupIds.indexOf(state.activeGroupId)

    switch (key) {
      case 'ArrowRight':
        if (withShift) {
          moveActiveTabToAdjacentGroup(1)
        } else {
          const nextIndex = (currentIndex + 1) % groupIds.length
          dispatch({
            type: 'SET_ACTIVE_GROUP',
            payload: { groupId: groupIds[nextIndex] }
          })
        }
        return true

      case 'ArrowLeft':
        if (withShift) {
          moveActiveTabToAdjacentGroup(-1)
        } else {
          const prevIndex = (currentIndex - 1 + groupIds.length) % groupIds.length
          dispatch({
            type: 'SET_ACTIVE_GROUP',
            payload: { groupId: groupIds[prevIndex] }
          })
        }
        return true

      case 'ArrowUp':
        focusPaneInDirection('up')
        return true

      case 'ArrowDown':
        focusPaneInDirection('down')
        return true

      case 'm':
      case 'M':
        log.debug('toggle maximize', { groupId: state.activeGroupId })
        dispatch({
          type: 'TOGGLE_MAXIMIZE_GROUP',
          payload: { groupId: state.activeGroupId }
        })
        return true

      case '=':
        log.debug('reset split ratios')
        dispatch({ type: 'RESET_SPLIT_RATIOS' })
        return true

      default:
        return false
    }
  }

  // The runner closes over tab state, which changes constantly. Keep the latest one
  // in a ref so it registers once per mount.
  const runChordKeyRef = useRef(runChordKey)
  useEffect(() => {
    runChordKeyRef.current = runChordKey
  })

  useEffect(
    () => registerPaneChordRunner((key, withShift) => runChordKeyRef.current(key, withShift)),
    []
  )

  return isActive
}

export default useChordShortcuts
