import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'

import { useAISettingsContext } from '@/contexts/ai-settings-context'
import { useDayPanel } from '@/contexts/day-panel-context'
import { useActiveTabIdentity } from '@/contexts/tabs'
import { AgentProvider } from './agent-context'
import { RIGHT_SIDEBAR_TAB_KEY } from './sidebar-tabs'

/**
 * Zero-UI observer that watches for the first agent-surface trigger
 * (`agent-chat` tab or persisted agent right-sidebar tab).
 *
 * Mounted only while `enabled && !activated`, then unmounted once `activated`
 * latches `true`, so neither `AgentFeatureProvider` nor `AgentProvider` ever
 * re-renders on tab switches, `setTabModified`, or day-panel toggles.
 */
function AgentActivationObserver({ onActivate }: { onActivate: () => void }): null {
  const activeTab = useActiveTabIdentity()
  const { isOpen: isDayPanelOpen } = useDayPanel()
  const shouldActivate =
    activeTab?.type === 'agent-chat' ||
    (isDayPanelOpen && readPersistedRightSidebarTab() === 'agent')

  useLayoutEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-live-state-to-parent -- one-shot activation latch so the observer can unmount once an agent surface opens
    if (shouldActivate) onActivate()
  }, [shouldActivate, onActivate])

  return null
}

/**
 * Gates the agent bootstrap (IPC probes + event subscription) so it only runs
 * once an agent surface is reachable.
 *
 * The gate never adds or removes a tree level: `AgentProvider` stays mounted
 * and only its `active` prop flips. Swapping between a fragment and a provider
 * changes the element type at this position, which makes React unmount and
 * remount the entire app below it — discarding the click that opened the agent
 * surface, so the sidebar tab only appeared to respond on the second click.
 */
export function AgentFeatureProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const { enabled } = useAISettingsContext()
  const [activated, setActivated] = useState(false)

  const handleActivate = useCallback(() => {
    setActivated(true)
  }, [])

  useEffect(() => {
    window.addEventListener('memry:agent-surface-opened', handleActivate)
    return () => window.removeEventListener('memry:agent-surface-opened', handleActivate)
  }, [handleActivate])

  return (
    <AgentProvider active={enabled && activated}>
      {enabled && !activated ? <AgentActivationObserver onActivate={handleActivate} /> : null}
      {children}
    </AgentProvider>
  )
}

function readPersistedRightSidebarTab(): string | null {
  try {
    return localStorage.getItem(RIGHT_SIDEBAR_TAB_KEY)
  } catch {
    return null
  }
}
