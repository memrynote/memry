import { commands } from '../../../../generated/bindings'
import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest'

import { CalendarViewProvider } from '@/contexts/calendar-view-context'
import { AISettingsProvider } from '@/contexts/ai-settings-context'
import { DayPanelProvider } from '@/contexts/day-panel-context'
import { TabProvider } from '@/contexts/tabs'
import { TabPane } from '@/components/split-view/tab-pane'
import { createTestQueryClient } from '@tests/utils/render'
import { GlobalDayPanel } from './global-day-panel'
import type * as ReactModule from 'react'

const journalPanelRenderCount = vi.hoisted(() => ({ current: 0 }))
const tabContentRenderCount = vi.hoisted(() => ({ current: 0 }))
const mockUseCalendarRange = vi.hoisted(() => vi.fn())
const mockUseJournalHeatmap = vi.hoisted(() => vi.fn())

vi.mock('@/components/tabs', () => ({
  TabBarWithDrag: () => <div data-testid="mock-tab-bar" />
}))

vi.mock('@/components/split-view/tab-content', () => ({
  TabContent: () => {
    tabContentRenderCount.current += 1
    return <div data-testid="mock-tab-content" />
  }
}))

vi.mock('@/hooks/use-calendar-range', () => ({
  useCalendarRange: mockUseCalendarRange
}))

vi.mock('@/hooks/use-journal', () => ({
  useJournalHeatmap: mockUseJournalHeatmap
}))

vi.mock('@/hooks/use-calendar-preferences', () => ({
  useCalendarPreferences: () => ({
    settings: {
      dayCellClickBehavior: 'journal',
      calendarPageClickOverride: 'calendar'
    },
    isLoading: false,
    error: null,
    updateSettings: async () => true
  }),
  resolveDayCellClickBehavior: () => 'journal',
  weekStartsOnFromSettings: () => 1
}))

vi.mock('@/agent-chat/agent-pane', () => ({
  AgentPane: () => <div>Agent chat</div>
}))

vi.mock('@/components/journal', async () => {
  const React = await vi.importActual<typeof ReactModule>('react')

  return {
    JournalDayPanel: ({
      date,
      onHoverColor
    }: {
      date: string
      onHoverColor?: (color: string | null) => void
    }) => {
      journalPanelRenderCount.current += 1
      if (journalPanelRenderCount.current > 8) {
        throw new Error('JournalDayPanel rendered too many times')
      }

      React.useEffect(() => {
        onHoverColor?.(null)
      })

      return React.createElement('div', {
        'data-testid': 'journal-day-panel',
        'data-date': date
      })
    }
  }
})

function renderPanel() {
  const queryClient = createTestQueryClient()

  return render(
    <QueryClientProvider client={queryClient}>
      <TabProvider>
        <DayPanelProvider defaultOpen>
          <CalendarViewProvider>
            <GlobalDayPanel />
          </CalendarViewProvider>
        </DayPanelProvider>
      </TabProvider>
    </QueryClientProvider>
  )
}

function renderPanelWithAISettings(aiEnabled: boolean) {
  const queryClient = createTestQueryClient()
  vi.mocked(commands.settingsGetAi).mockResolvedValue({
    enabled: aiEnabled,
    imageEmbeddings: true,
    summarizeLongNotes: false,
    summarizeAgent: 'auto'
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <AISettingsProvider>
        <TabProvider>
          <DayPanelProvider defaultOpen>
            <CalendarViewProvider>
              <GlobalDayPanel />
            </CalendarViewProvider>
          </DayPanelProvider>
        </TabProvider>
      </AISettingsProvider>
    </QueryClientProvider>
  )
}

describe('GlobalDayPanel', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.dir = ''
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 })
    journalPanelRenderCount.current = 0
    tabContentRenderCount.current = 0
    mockUseCalendarRange.mockReturnValue({ items: [] })
    mockUseJournalHeatmap.mockReturnValue({ data: [] })
  })

  afterEach(() => {
    document.documentElement.dir = ''
  })

  it('does not loop when the day summary clears the current hover color', () => {
    renderPanel()

    expect(screen.getByTestId('journal-day-panel')).toBeInTheDocument()
    expect(journalPanelRenderCount.current).toBeLessThanOrEqual(2)
  })

  it('dots a day that has a task while no Calendar tab is open', () => {
    const today = new Date()
    today.setHours(9, 0, 0, 0)
    mockUseCalendarRange.mockReturnValue({
      items: [{ visualType: 'task', startAt: today.toISOString(), endAt: null, isAllDay: false }]
    })

    renderPanel()

    const selectedDay = document.querySelector('button[aria-pressed="true"]')
    expect(selectedDay?.querySelector('span[style*="background-color"]')).toBeInTheDocument()
  })

  it('switches between day and agent sidebar tabs', async () => {
    const user = userEvent.setup()
    renderPanel()

    expect(screen.getByRole('tab', { name: /Day/ })).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('tab', { name: /Agent/ }))

    expect(await screen.findByText('Agent chat')).toBeInTheDocument()
    expect(screen.queryByTestId('journal-day-panel')).not.toBeInTheDocument()
  })

  it('covers the tab bar instead of starting below it', () => {
    renderPanel()

    const container = document.querySelector('[data-slot="day-panel-container"]')

    expect(container).toHaveClass('top-0')
    expect(container).not.toHaveClass('top-[37px]')
  })

  it('renders with only a left border edge', () => {
    renderPanel()

    const container = document.querySelector('[data-slot="day-panel-container"]')

    expect(container).toHaveClass('bg-background')
    expect(container).not.toHaveClass('bg-sidebar')
    expect(container).toHaveClass('border-s')
    expect(container).toHaveClass('border-border')
    expect(container).not.toHaveClass('border-b')
  })

  it('keeps the day panel toggle at the far edge when open', () => {
    renderPanel()

    const headerActions = document.querySelector('[data-slot="day-panel-header-actions"]')
    const toggleSlot = document.querySelector('[data-slot="day-panel-toggle-slot"]')

    expect(headerActions).toBeInTheDocument()
    expect(headerActions).toHaveClass('ms-auto')
    expect(toggleSlot).toBeInTheDocument()
    expect(toggleSlot).toHaveClass('pe-[13px]')
  })

  it('hides the agent sidebar tab when AI is disabled', async () => {
    renderPanelWithAISettings(false)

    expect(await screen.findByRole('tab', { name: /Day/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: /Agent/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('journal-day-panel')).toBeInTheDocument()
  })

  it('updates TabPane marginInlineEnd and GlobalDayPanel width imperatively during drag with zero re-renders', () => {
    const queryClient = createTestQueryClient()
    const initialTabState = {
      tabGroups: {
        'group-1': {
          id: 'group-1',
          tabs: [
            {
              id: 'tab-1',
              type: 'note' as const,
              title: 'Note',
              icon: 'file-text',
              path: '/notes/1',
              isPinned: false,
              isModified: false,
              isPreview: false,
              isDeleted: false,
              openedAt: 1,
              lastAccessedAt: 1
            }
          ],
          activeTabId: 'tab-1',
          isActive: true,
          back: [],
          forward: []
        }
      },
      layout: { type: 'leaf' as const, tabGroupId: 'group-1' },
      activeGroupId: 'group-1',
      settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' as const },
      recentlyClosed: []
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TabProvider initialState={initialTabState}>
          <DayPanelProvider defaultOpen>
            <CalendarViewProvider>
              <TabPane groupId="group-1" isActive />
              <GlobalDayPanel />
            </CalendarViewProvider>
          </DayPanelProvider>
        </TabProvider>
      </QueryClientProvider>
    )

    const paneContent = screen.getByTestId('mock-tab-content').parentElement!
    const panelContainer = document.querySelector<HTMLElement>('[data-slot="day-panel-container"]')!
    const panelInner = document.querySelector<HTMLElement>('[data-slot="day-panel-inner"]')!
    expect(paneContent.style.marginInlineEnd).toBe('320px')
    expect(panelContainer.style.width).toBe('320px')
    expect(panelInner.style.width).toBe('320px')

    const rail = screen.getByRole('button', { name: 'Resize Day Panel' })
    fireEvent.mouseDown(rail, { clientX: 800 })
    const journalRendersAfterDown = journalPanelRenderCount.current
    const tabRendersAfterDown = tabContentRenderCount.current

    // Drag left by 60px in 60 separate mousemove events: 0 React re-renders
    for (let i = 1; i <= 60; i += 1) {
      fireEvent.mouseMove(document, { clientX: 800 - i })
      const expected = `${320 + i}px`
      expect(paneContent.style.marginInlineEnd).toBe(expected)
      expect(panelContainer.style.width).toBe(expected)
      expect(panelInner.style.width).toBe(expected)
    }
    expect(journalPanelRenderCount.current).toBe(journalRendersAfterDown)
    expect(tabContentRenderCount.current).toBe(tabRendersAfterDown)
    expect(localStorage.getItem('day-panel-width')).toBeNull()

    // Clamps to max (600) and min (280)
    fireEvent.mouseMove(document, { clientX: 100 })
    expect(panelContainer.style.width).toBe('600px')
    expect(paneContent.style.marginInlineEnd).toBe('600px')
    fireEvent.mouseMove(document, { clientX: 1200 })
    expect(panelContainer.style.width).toBe('280px')
    expect(paneContent.style.marginInlineEnd).toBe('280px')
    fireEvent.mouseMove(document, { clientX: 700 })
    expect(panelContainer.style.width).toBe('420px')
    expect(paneContent.style.marginInlineEnd).toBe('420px')
    expect(journalPanelRenderCount.current).toBe(journalRendersAfterDown)
    expect(tabContentRenderCount.current).toBe(tabRendersAfterDown)

    fireEvent.mouseUp(document)
    expect(localStorage.getItem('day-panel-width')).toBe('420')

    // Responsive viewport shrink clamps rendered width without overwriting stored preference
    const journalRendersBeforeResize = journalPanelRenderCount.current
    const tabRendersBeforeResize = tabContentRenderCount.current
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 })
    fireEvent(window, new Event('resize'))
    expect(panelContainer.style.width).toBe('350px')
    expect(paneContent.style.marginInlineEnd).toBe('350px')
    expect(localStorage.getItem('day-panel-width')).toBe('420')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 })
    fireEvent(window, new Event('resize'))
    expect(panelContainer.style.width).toBe('420px')
    expect(paneContent.style.marginInlineEnd).toBe('420px')
    expect(journalPanelRenderCount.current).toBe(journalRendersBeforeResize)
    expect(tabContentRenderCount.current).toBe(tabRendersBeforeResize)

    // Double-click resets to default (320px) and persists with 0 re-renders
    fireEvent.doubleClick(rail)
    expect(panelContainer.style.width).toBe('320px')
    expect(paneContent.style.marginInlineEnd).toBe('320px')
    expect(localStorage.getItem('day-panel-width')).toBe('320')

    // Keyboard resize steps width and Home resets with 0 re-renders
    fireEvent.keyDown(rail, { key: 'ArrowLeft' })
    expect(panelContainer.style.width).toBe('336px')
    expect(paneContent.style.marginInlineEnd).toBe('336px')
    expect(localStorage.getItem('day-panel-width')).toBe('336')
    fireEvent.keyDown(rail, { key: 'Home' })
    expect(panelContainer.style.width).toBe('320px')
    expect(paneContent.style.marginInlineEnd).toBe('320px')
    expect(journalPanelRenderCount.current).toBe(journalRendersBeforeResize)
    expect(tabContentRenderCount.current).toBe(tabRendersBeforeResize)
  })

  it('widens rightward in RTL and cleans up on window blur and unmount', () => {
    document.documentElement.dir = 'rtl'
    const { unmount } = renderPanel()
    const rail = screen.getByRole('button', { name: 'Resize Day Panel' })
    const panelContainer = document.querySelector<HTMLElement>('[data-slot="day-panel-container"]')!

    fireEvent.mouseDown(rail, { clientX: 300 })
    fireEvent.mouseMove(document, { clientX: 360 })
    expect(panelContainer.style.width).toBe('380px')
    expect(document.body.style.cursor).toBe('col-resize')

    fireEvent.blur(window)
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
    expect(localStorage.getItem('day-panel-width')).toBe('380')

    fireEvent.mouseDown(rail, { clientX: 360 })
    fireEvent.mouseMove(document, { clientX: 400 })
    unmount()
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
    expect(localStorage.getItem('day-panel-width')).toBe('420')
  })
})
