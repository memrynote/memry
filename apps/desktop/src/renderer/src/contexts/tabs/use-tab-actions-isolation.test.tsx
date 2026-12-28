import React, { useEffect } from 'react'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TabProvider, useTabActions, useTabSelector } from '@/contexts/tabs'
import { SettingsModalProvider } from '@/contexts/settings-modal-context'
import { TabPageTelemetry } from '@/App'
import { useMouseNavButtons } from '@/hooks/use-mouse-nav-buttons'
import { useOpenTarget } from '@/hooks/use-open-target'
import { useSidebarNavigation } from '@/hooks/use-sidebar-navigation'
import { AccessibleTab } from '@/components/tabs/accessible-tab'
import { FEATURES_SETTINGS_DEFAULTS } from '@memry/contracts/settings-schemas'
import type { Tab } from '@/contexts/tabs/types'

const telemetryMocks = vi.hoisted(() => ({
  trackTelemetry: vi.fn(),
  markLaunchSurfaceReady: vi.fn()
}))

vi.mock('@/lib/telemetry', () => ({
  trackTelemetry: (...args: unknown[]) => telemetryMocks.trackTelemetry(...args)
}))

vi.mock('@/lib/launch-restore', () => ({
  markLaunchSurfaceReady: (...args: unknown[]) => telemetryMocks.markLaunchSurfaceReady(...args)
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/services/window-service', () => ({
  windowApi: {
    requestNavigation: vi.fn(),
    onAppNavigationCommand: () => () => {}
  }
}))

vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({ flags: FEATURES_SETTINGS_DEFAULTS })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { openPagesInNewTab: true } })
}))

const staticTab: Tab = {
  id: 'tab-static',
  type: 'note',
  title: 'Static',
  icon: 'file-text',
  path: '/notes/static',
  entityId: 'static',
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: 1,
  lastAccessedAt: 1
}

describe('useTabActions isolation and TabPageTelemetry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not re-render action-only callers on tab switches or setTabModified while TabPageTelemetry tracks page views', () => {
    const onActionsRender = vi.fn()
    const onMouseNavRender = vi.fn()
    const onAccessibleTabRender = vi.fn()
    const actionsBox: { current: ReturnType<typeof useTabActions> | null } = { current: null }

    const ActionsProbe = React.memo(function ActionsProbe() {
      const actions = useTabActions()
      onActionsRender()
      useEffect(() => {
        actionsBox.current = actions
      }, [actions])
      return null
    })

    const MouseNavProbe = React.memo(function MouseNavProbe() {
      useMouseNavButtons()
      onMouseNavRender()
      return null
    })

    const AccessibleTabProbe = React.memo(function AccessibleTabProbe() {
      onAccessibleTabRender()
      return (
        <AccessibleTab
          tab={staticTab}
          groupId="group-1"
          isActive={false}
          isFocused={false}
          index={0}
          totalTabs={1}
        />
      )
    })

    render(
      <TabProvider>
        <TabPageTelemetry />
        <ActionsProbe />
        <MouseNavProbe />
        <AccessibleTabProbe />
      </TabProvider>
    )

    expect(onActionsRender).toHaveBeenCalledTimes(1)
    expect(onMouseNavRender).toHaveBeenCalledTimes(1)
    expect(onAccessibleTabRender).toHaveBeenCalledTimes(1)
    expect(telemetryMocks.trackTelemetry).toHaveBeenCalledTimes(1)
    expect(telemetryMocks.trackTelemetry).toHaveBeenLastCalledWith('page_viewed', {
      surface: 'home',
      action: 'viewed',
      objectType: 'home'
    })

    // Open a note tab, toggle its modified flag, and open a calendar tab.
    act(() => {
      actionsBox.current?.openTab({
        type: 'note',
        title: 'Note A',
        icon: 'file-text',
        path: '/notes/note-a',
        entityId: 'note-a',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })

    expect(telemetryMocks.trackTelemetry).toHaveBeenCalledTimes(2)
    expect(telemetryMocks.trackTelemetry).toHaveBeenLastCalledWith('page_viewed', {
      surface: 'notes',
      action: 'viewed',
      objectType: 'note'
    })

    const activeNoteId = actionsBox.current?.getActiveTabSnapshot()?.id
    expect(activeNoteId).toBeTruthy()

    // Toggling isModified must neither re-render action-only callers nor re-emit page_viewed.
    act(() => {
      if (activeNoteId) {
        actionsBox.current?.setTabModified(activeNoteId, true)
        actionsBox.current?.setTabModified(activeNoteId, false)
      }
    })
    expect(telemetryMocks.trackTelemetry).toHaveBeenCalledTimes(2)

    // Opening a second note tab of the same type deduplicates page_viewed.
    act(() => {
      actionsBox.current?.openTab({
        type: 'note',
        title: 'Note B',
        icon: 'file-text',
        path: '/notes/note-b',
        entityId: 'note-b',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })
    expect(telemetryMocks.trackTelemetry).toHaveBeenCalledTimes(2)

    // Switching to calendar emits a new page_viewed and marks launch surface ready.
    act(() => {
      actionsBox.current?.openTab({
        type: 'calendar',
        title: 'Calendar',
        icon: 'calendar',
        path: '/calendar',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })
    expect(telemetryMocks.trackTelemetry).toHaveBeenCalledTimes(3)
    expect(telemetryMocks.trackTelemetry).toHaveBeenLastCalledWith('page_viewed', {
      surface: 'calendar',
      action: 'viewed',
      objectType: 'calendar'
    })
    expect(telemetryMocks.markLaunchSurfaceReady).toHaveBeenCalledWith('calendar')

    // Zero extra renders across every action-only consumer.
    expect(onActionsRender).toHaveBeenCalledTimes(1)
    expect(onMouseNavRender).toHaveBeenCalledTimes(1)
    expect(onAccessibleTabRender).toHaveBeenCalledTimes(1)
  })

  it('does not re-render useOpenTarget, useSidebarNavigation, or unrelated useTabSelector callers on tab switches or setTabModified', () => {
    const onOpenTargetRender = vi.fn()
    const onSidebarNavRender = vi.fn()
    const onJournalDateRender = vi.fn()
    const actionsBox: { current: ReturnType<typeof useTabActions> | null } = { current: null }
    const openTargetBox: { current: ReturnType<typeof useOpenTarget> | null } = { current: null }
    const sidebarNavBox: { current: ReturnType<typeof useSidebarNavigation> | null } = {
      current: null
    }
    let lastSelectedDate: string | undefined

    const ActionsProbe = React.memo(function ActionsProbe() {
      const actions = useTabActions()
      useEffect(() => {
        actionsBox.current = actions
      }, [actions])
      return null
    })

    const OpenTargetProbe = React.memo(function OpenTargetProbe() {
      const api = useOpenTarget()
      onOpenTargetRender()
      useEffect(() => {
        openTargetBox.current = api
      }, [api])
      return null
    })

    const SidebarNavProbe = React.memo(function SidebarNavProbe() {
      const api = useSidebarNavigation()
      onSidebarNavRender()
      useEffect(() => {
        sidebarNavBox.current = api
      }, [api])
      return null
    })

    const JournalDateSelectorProbe = React.memo(function JournalDateSelectorProbe() {
      const date = useTabSelector((state) => {
        for (const group of Object.values(state.tabGroups)) {
          const journal = group.tabs.find((t) => t.type === 'journal')
          if (journal) {
            const raw = journal.viewState?.date
            return typeof raw === 'string' ? raw : undefined
          }
        }
        return undefined
      })
      onJournalDateRender()
      useEffect(() => {
        lastSelectedDate = date
      }, [date])
      return null
    })

    render(
      <SettingsModalProvider>
        <TabProvider>
          <ActionsProbe />
          <OpenTargetProbe />
          <SidebarNavProbe />
          <JournalDateSelectorProbe />
        </TabProvider>
      </SettingsModalProvider>
    )

    expect(onOpenTargetRender).toHaveBeenCalledTimes(1)
    expect(onSidebarNavRender).toHaveBeenCalledTimes(1)
    expect(onJournalDateRender).toHaveBeenCalledTimes(1)

    // Open a journal tab with date 2026-01-15: only JournalDateSelectorProbe re-renders.
    act(() => {
      sidebarNavBox.current?.openSidebarItem({
        type: 'journal',
        title: 'Journal',
        path: '/journal',
        viewState: { date: '2026-01-15' }
      })
    })
    expect(lastSelectedDate).toBe('2026-01-15')
    expect(onOpenTargetRender).toHaveBeenCalledTimes(1)
    expect(onSidebarNavRender).toHaveBeenCalledTimes(1)
    expect(onJournalDateRender).toHaveBeenCalledTimes(2)

    const journalTabId = actionsBox.current?.getActiveTabSnapshot()?.id
    expect(journalTabId).toBeTruthy()

    // Non-date mutations (setTabModified, title, scroll, unrelated tab open + split)
    // must cause 0 re-renders on all three probes.
    act(() => {
      if (journalTabId) {
        actionsBox.current?.setTabModified(journalTabId, true)
        actionsBox.current?.updateTabTitle(journalTabId, 'Journal Edited')
        actionsBox.current?.saveTabState(journalTabId, { scrollPosition: 320 })
        actionsBox.current?.setTabModified(journalTabId, false)
      }
      openTargetBox.current?.openToTheSide({
        type: 'note',
        title: 'Side Note',
        icon: 'file-text',
        path: '/notes/side-note',
        entityId: 'side-note',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    })

    expect(Object.keys(actionsBox.current?.getState().tabGroups ?? {})).toHaveLength(2)
    expect(
      sidebarNavBox.current?.isOpenInTab({
        type: 'note',
        title: 'Side Note',
        path: '/notes/side-note',
        entityId: 'side-note'
      })
    ).toBe(true)
    expect(onOpenTargetRender).toHaveBeenCalledTimes(1)
    expect(onSidebarNavRender).toHaveBeenCalledTimes(1)
    expect(onJournalDateRender).toHaveBeenCalledTimes(2)

    // Updating the journal tab's date notifies only JournalDateSelectorProbe.
    act(() => {
      actionsBox.current?.openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: { date: '2026-01-20' }
      })
    })
    expect(lastSelectedDate).toBe('2026-01-20')
    expect(onOpenTargetRender).toHaveBeenCalledTimes(1)
    expect(onSidebarNavRender).toHaveBeenCalledTimes(1)
    expect(onJournalDateRender).toHaveBeenCalledTimes(3)
  })
})
