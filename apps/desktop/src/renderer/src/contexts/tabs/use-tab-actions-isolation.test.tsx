import React, { useEffect } from 'react'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TabProvider, useTabActions } from '@/contexts/tabs'
import { TabPageTelemetry } from '@/App'
import { useMouseNavButtons } from '@/hooks/use-mouse-nav-buttons'
import { AccessibleTab } from '@/components/tabs/accessible-tab'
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
})
