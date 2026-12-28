import React, { useEffect } from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TabProvider, useTabActions } from '@/contexts/tabs'
import { DayPanelProvider, useDayPanel } from '@/contexts/day-panel-context'

const mocks = vi.hoisted(() => ({
  agentProviderRenders: vi.fn(),
  lastActiveProp: false,
  aiEnabled: true
}))

vi.mock('@/contexts/ai-settings-context', () => ({
  useAISettingsContext: () => ({
    enabled: mocks.aiEnabled,
    isLoading: false,
    reload: async () => {}
  })
}))

vi.mock('../agent-context', () => ({
  AgentProvider: ({ active, children }: { active?: boolean; children: React.ReactNode }) => {
    mocks.lastActiveProp = Boolean(active)
    mocks.agentProviderRenders(Boolean(active))
    return <>{children}</>
  }
}))

import { AgentFeatureProvider } from '../agent-feature-provider'
import { RIGHT_SIDEBAR_TAB_KEY } from '../sidebar-tabs'

function Controls({
  tabActionsRef,
  dayPanelRef
}: {
  tabActionsRef: { current: ReturnType<typeof useTabActions> | null }
  dayPanelRef: { current: ReturnType<typeof useDayPanel> | null }
}): null {
  const tabActions = useTabActions()
  const dayPanel = useDayPanel()
  useEffect(() => {
    tabActionsRef.current = tabActions
    dayPanelRef.current = dayPanel
  }, [tabActions, dayPanel, tabActionsRef, dayPanelRef])
  return null
}

describe('AgentFeatureProvider render isolation', () => {
  beforeEach(() => {
    localStorage.clear()
    mocks.agentProviderRenders.mockReset()
    mocks.lastActiveProp = false
    mocks.aiEnabled = true
  })

  it('does not re-render AgentProvider on tab switches, setTabModified, or day-panel toggles before or after activation', async () => {
    const tabActionsRef: { current: ReturnType<typeof useTabActions> | null } = { current: null }
    const dayPanelRef: { current: ReturnType<typeof useDayPanel> | null } = { current: null }

    render(
      <DayPanelProvider defaultOpen={false}>
        <TabProvider>
          <AgentFeatureProvider>
            <Controls tabActionsRef={tabActionsRef} dayPanelRef={dayPanelRef} />
          </AgentFeatureProvider>
        </TabProvider>
      </DayPanelProvider>
    )

    expect(mocks.agentProviderRenders).toHaveBeenCalledTimes(1)
    expect(mocks.lastActiveProp).toBe(false)

    // Before activation: tab switches, setTabModified, title updates, and non-agent day panel toggles
    // must never re-render AgentProvider.
    act(() => {
      tabActionsRef.current?.openTab({
        type: 'note',
        title: 'Note 1',
        icon: 'file-text',
        path: '/notes/n1',
        entityId: 'n1',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })
    const n1Id = tabActionsRef.current?.getActiveTabSnapshot()?.id
    act(() => {
      if (n1Id) {
        tabActionsRef.current?.setTabModified(n1Id, true)
        tabActionsRef.current?.updateTabTitle(n1Id, 'Note 1 Edited')
        tabActionsRef.current?.setTabModified(n1Id, false)
      }
      dayPanelRef.current?.toggle()
      dayPanelRef.current?.toggle()
    })
    expect(mocks.agentProviderRenders).toHaveBeenCalledTimes(1)
    expect(mocks.lastActiveProp).toBe(false)

    // Opening an agent-chat tab activates AgentProvider once and unmounts the observer.
    act(() => {
      tabActionsRef.current?.openTab({
        type: 'agent-chat',
        title: 'Agent',
        icon: 'sparkles',
        path: '/agent-chat/conv-1',
        entityId: 'conv-1',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })
    await waitFor(() => expect(mocks.lastActiveProp).toBe(true))
    const rendersAfterActivation = mocks.agentProviderRenders.mock.calls.length

    // After activation: subsequent tab switches, setTabModified, title updates, and day-panel toggles
    // cause 0 re-renders of AgentFeatureProvider / AgentProvider.
    act(() => {
      tabActionsRef.current?.openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
      const journalId = tabActionsRef.current?.getActiveTabSnapshot()?.id
      if (journalId) {
        tabActionsRef.current?.setTabModified(journalId, true)
        tabActionsRef.current?.updateTabTitle(journalId, 'Journal Updated')
        tabActionsRef.current?.saveTabState(journalId, { scrollPosition: 500 })
      }
      dayPanelRef.current?.open()
      dayPanelRef.current?.close()
    })

    expect(mocks.agentProviderRenders).toHaveBeenCalledTimes(rendersAfterActivation)
    expect(mocks.lastActiveProp).toBe(true)
  })

  it('activates when the persisted right sidebar tab is agent and day panel opens', async () => {
    localStorage.setItem(RIGHT_SIDEBAR_TAB_KEY, 'agent')
    const tabActionsRef: { current: ReturnType<typeof useTabActions> | null } = { current: null }
    const dayPanelRef: { current: ReturnType<typeof useDayPanel> | null } = { current: null }

    render(
      <DayPanelProvider defaultOpen={false}>
        <TabProvider>
          <AgentFeatureProvider>
            <Controls tabActionsRef={tabActionsRef} dayPanelRef={dayPanelRef} />
          </AgentFeatureProvider>
        </TabProvider>
      </DayPanelProvider>
    )

    expect(mocks.lastActiveProp).toBe(false)

    act(() => {
      dayPanelRef.current?.open()
    })

    await waitFor(() => expect(mocks.lastActiveProp).toBe(true))
  })
})
