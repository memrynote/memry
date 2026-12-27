import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type * as RadixHoverCard from '@radix-ui/react-hover-card'
import { TabHoverPreview } from './tab-hover-preview'
import type { Tab } from '@/contexts/tabs/types'
import { notesService } from '@/services/notes-service'

const hoverCardStats = vi.hoisted(() => ({
  mountedRoots: 0
}))

vi.mock('@radix-ui/react-hover-card', async (importOriginal) => {
  const actual = await importOriginal<typeof RadixHoverCard>()
  const React = await import('react')
  const TrackedRoot: typeof actual.Root = (props) => {
    React.useEffect(() => {
      hoverCardStats.mountedRoots += 1
      return () => {
        hoverCardStats.mountedRoots -= 1
      }
    }, [])
    return React.createElement(actual.Root, props)
  }
  return { ...actual, Root: TrackedRoot, HoverCard: TrackedRoot }
})

const createTab = (overrides: Partial<Tab> = {}): Tab => ({
  id: 'tab-1',
  type: 'note',
  title: 'My Note',
  icon: 'file-text',
  path: '/notes/my-note',
  entityId: 'note-1',
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: Date.now(),
  lastAccessedAt: Date.now(),
  ...overrides
})

describe('TabHoverPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoverCardStats.mountedRoots = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('non-note tabs', () => {
    it('should render children directly for inbox tabs', () => {
      // #given
      const tab = createTab({ type: 'inbox', title: 'Inbox' })

      // #when
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Inbox Tab</div>
        </TabHoverPreview>
      )

      // #then — children rendered, no hover card wrapper
      expect(screen.getByTestId('tab-content')).toBeInTheDocument()
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
    })

    it('should render children directly for tasks tabs', () => {
      // #given
      const tab = createTab({ type: 'tasks', title: 'Tasks' })

      // #when
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Tasks Tab</div>
        </TabHoverPreview>
      )

      // #then
      expect(screen.getByTestId('tab-content')).toBeInTheDocument()
    })

    it('should render children directly for graph tabs', () => {
      // #given
      const tab = createTab({ type: 'graph', title: 'Graph' })

      // #when
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Graph Tab</div>
        </TabHoverPreview>
      )

      // #then
      expect(screen.getByTestId('tab-content')).toBeInTheDocument()
    })
  })

  describe('note tabs', () => {
    it('should render children for note tabs', () => {
      // #given
      const tab = createTab({ type: 'note', title: 'My Note' })

      // #when
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Note Tab</div>
        </TabHoverPreview>
      )

      // #then — children still rendered (HoverCardTrigger wraps them)
      expect(screen.getByTestId('tab-content')).toBeInTheDocument()
    })

    it('should render children for journal tabs', () => {
      // #given
      const tab = createTab({ type: 'journal', title: 'March 28' })

      // #when
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Journal Tab</div>
        </TabHoverPreview>
      )

      // #then
      expect(screen.getByTestId('tab-content')).toBeInTheDocument()
    })
  })

  describe('previewable tab types', () => {
    const previewableTypes = ['note', 'journal', 'file'] as const
    const nonPreviewableTypes = ['inbox', 'tasks', 'graph', 'search', 'calendar'] as const

    it.each(previewableTypes)('should wrap %s tab with hover card trigger', (tabType) => {
      // #given
      const tab = createTab({ type: tabType })

      // #when
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Tab</div>
        </TabHoverPreview>
      )

      // #then — wrapper div with data-tab-hover-trigger has the hover-card-trigger slot
      const wrapper = screen.getByTestId('tab-content').closest('[data-tab-hover-trigger]')
      expect(wrapper).toBeInTheDocument()
      expect(wrapper?.closest('[data-slot="hover-card-trigger"]') ?? wrapper).toHaveAttribute(
        'data-tab-hover-trigger'
      )
    })

    it.each(nonPreviewableTypes)('should NOT wrap %s tab with hover card trigger', (tabType) => {
      // #given
      const tab = createTab({ type: tabType })

      // #when
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Tab</div>
        </TabHoverPreview>
      )

      // #then — no wrapper div
      const wrapper = screen.getByTestId('tab-content').closest('[data-tab-hover-trigger]')
      expect(wrapper).toBeNull()
    })
  })

  describe('lazy mount, hover/focus delays, and drag suppression', () => {
    it('mounts 0 Radix HoverCard roots while idle, opens after 400ms hover, and unmounts after 200ms leave', async () => {
      vi.useFakeTimers()
      const previewSpy = vi.spyOn(notesService, 'previewByTitle').mockResolvedValue({
        id: 'note-1',
        title: 'My Note',
        snippet: 'Preview snippet',
        emoji: null,
        iconColor: null,
        tags: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        matchedName: null,
        path: 'My Note.md',
        cover: null,
        description: null,
        bodyText: null
      })

      const tab = createTab({ type: 'note', title: 'My Note' })
      render(
        <TabHoverPreview tab={tab}>
          <div data-testid="tab-content">Note Tab</div>
        </TabHoverPreview>
      )

      // Idle: zero Radix HoverCard roots and zero preview fetches
      expect(hoverCardStats.mountedRoots).toBe(0)
      expect(previewSpy).not.toHaveBeenCalled()

      const trigger = screen.getByTestId('tab-content').closest('[data-tab-hover-trigger]')!

      // Brief hover shorter than 400ms cancels cleanly without ever mounting HoverCard
      fireEvent.pointerEnter(trigger, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(250)
      })
      fireEvent.pointerLeave(trigger, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(hoverCardStats.mountedRoots).toBe(0)
      expect(previewSpy).not.toHaveBeenCalled()

      // Full hover opens after 400ms
      fireEvent.pointerEnter(trigger, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(hoverCardStats.mountedRoots).toBe(1)
      expect(previewSpy).toHaveBeenCalledWith('My Note')

      // Leaving closes after 200ms and unmounts back to 0 roots
      fireEvent.pointerLeave(trigger, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(100)
      })
      expect(hoverCardStats.mountedRoots).toBe(1)
      act(() => {
        vi.advanceTimersByTime(100)
      })
      expect(hoverCardStats.mountedRoots).toBe(0)

      previewSpy.mockRestore()
    })

    it('opens on keyboard focus and closes on blur', () => {
      vi.useFakeTimers()
      const previewSpy = vi.spyOn(notesService, 'previewByTitle').mockResolvedValue(null)
      const tab = createTab({ type: 'note', title: 'Focus Note' })

      render(
        <TabHoverPreview tab={tab}>
          <button type="button" data-testid="tab-btn">
            Focus Note
          </button>
        </TabHoverPreview>
      )

      const btn = screen.getByTestId('tab-btn')
      fireEvent.focus(btn)
      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(hoverCardStats.mountedRoots).toBe(1)

      fireEvent.blur(btn)
      act(() => {
        vi.advanceTimersByTime(200)
      })
      expect(hoverCardStats.mountedRoots).toBe(0)

      previewSpy.mockRestore()
    })

    it('immediately closes and suppresses hover preview while dragging (disabled=true)', () => {
      vi.useFakeTimers()
      const previewSpy = vi.spyOn(notesService, 'previewByTitle').mockResolvedValue(null)
      const tab = createTab({ type: 'note', title: 'Dragged Note' })

      const { rerender } = render(
        <TabHoverPreview tab={tab} disabled={false}>
          <div data-testid="tab-content">Dragged Note</div>
        </TabHoverPreview>
      )

      const trigger = screen.getByTestId('tab-content').closest('[data-tab-hover-trigger]')!
      fireEvent.pointerEnter(trigger, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(hoverCardStats.mountedRoots).toBe(1)

      // Drag starts -> preview unmounts immediately
      rerender(
        <TabHoverPreview tab={tab} disabled>
          <div data-testid="tab-content">Dragged Note</div>
        </TabHoverPreview>
      )
      expect(hoverCardStats.mountedRoots).toBe(0)

      // Drag ends -> preview stays closed (never stuck open)
      rerender(
        <TabHoverPreview tab={tab} disabled={false}>
          <div data-testid="tab-content">Dragged Note</div>
        </TabHoverPreview>
      )
      expect(hoverCardStats.mountedRoots).toBe(0)

      // Pending open timer cancelled if drag starts before 400ms
      fireEvent.pointerEnter(trigger, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(200)
      })
      rerender(
        <TabHoverPreview tab={tab} disabled>
          <div data-testid="tab-content">Dragged Note</div>
        </TabHoverPreview>
      )
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(hoverCardStats.mountedRoots).toBe(0)

      previewSpy.mockRestore()
    })
  })
})
