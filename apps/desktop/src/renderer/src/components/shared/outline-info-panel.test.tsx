import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@tests/utils/render'
import { syncService } from '@/services/sync-service'
import {
  MAX_COLLAPSED_OUTLINE_TICKS,
  OUTLINE_VIRTUALIZE_THRESHOLD,
  OutlineInfoPanel,
  type HeadingItem
} from './outline-info-panel'

afterEach(() => {
  vi.restoreAllMocks()
})

const stats = {
  wordCount: 12,
  characterCount: 64,
  createdAt: '2026-05-10T00:00:00.000Z',
  modifiedAt: '2026-05-11T00:00:00.000Z'
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(syncService, 'getNoteSyncState').mockResolvedValue({
    state: 'pending',
    waitingSince: Date.now() - 60_000,
    lastSentAt: null,
    bodyConfirmedAt: null,
    lastFailedAt: null,
    lastRejectedAt: null
  })
})

function hoverPanel(container: HTMLElement): void {
  const panel = container.querySelector('.outline-indicator')
  expect(panel).not.toBeNull()
  fireEvent.mouseEnter(panel as Element)
}

describe('OutlineInfoPanel without headings (#2779)', () => {
  it('#given a note with no headings #then hovering the panel shows its sync line', async () => {
    const { container } = renderWithProviders(
      <OutlineInfoPanel headings={[]} stats={stats} noteId="n1" />
    )

    hoverPanel(container)

    expect(await screen.findByText('Waiting since 1 minute ago')).toBeInTheDocument()
    expect(syncService.getNoteSyncState).toHaveBeenCalledWith('n1')
    expect(screen.getByText('12 words')).toBeInTheDocument()
  })

  it('#given a note id but no stats yet #then the sync line still shows', async () => {
    const { container } = renderWithProviders(<OutlineInfoPanel headings={[]} noteId="n1" />)

    hoverPanel(container)

    expect(await screen.findByText('Waiting since 1 minute ago')).toBeInTheDocument()
  })

  it('#given no headings, stats or note #then nothing renders', () => {
    const { container } = renderWithProviders(<OutlineInfoPanel headings={[]} />)

    expect(container.querySelector('.outline-indicator')).toBeNull()
  })
})

function makeHeadings(count: number): HeadingItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `h-${i}`,
    level: (i % 3) + 1,
    text: `Heading ${i}`,
    position: i * 40
  }))
}

describe('OutlineInfoPanel virtualization and collapsed rail bounds', () => {
  it('renders inline up to threshold and virtualizes large outlines with click-to-jump parity', () => {
    const onHeadingClick = vi.fn()
    const inlineHeadings = makeHeadings(OUTLINE_VIRTUALIZE_THRESHOLD)
    const { container, rerender } = renderWithProviders(
      <OutlineInfoPanel
        headings={inlineHeadings}
        activeHeadingId="h-0"
        onHeadingClick={onHeadingClick}
      />
    )

    expect(container.querySelectorAll('.outline-line')).toHaveLength(OUTLINE_VIRTUALIZE_THRESHOLD)
    hoverPanel(container)
    expect(screen.queryByTestId('outline-virtual-scroll')).toBeNull()
    expect(container.querySelectorAll('button[data-heading-id]')).toHaveLength(
      OUTLINE_VIRTUALIZE_THRESHOLD
    )

    const largeHeadings = makeHeadings(500)
    rerender(
      <OutlineInfoPanel
        headings={largeHeadings}
        activeHeadingId="h-0"
        onHeadingClick={onHeadingClick}
      />
    )

    const scrollNav = screen.getByTestId('outline-virtual-scroll')
    const renderedItems = scrollNav.querySelectorAll('[role="listitem"]')
    expect(renderedItems.length).toBeGreaterThan(0)
    expect(renderedItems.length).toBeLessThan(60)
    expect(renderedItems[0].getAttribute('aria-setsize')).toBe('500')
    expect(renderedItems[0].getAttribute('aria-posinset')).toBe('1')

    fireEvent.click(screen.getByText('Heading 2'))
    expect(onHeadingClick).toHaveBeenCalledWith('h-2')
  })

  it('caps collapsed rail ticks for 500-heading documents and scales row measurement at 24px font', () => {
    const prevFontSize = document.documentElement.style.fontSize
    document.documentElement.style.fontSize = '24px'

    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.index !== undefined ? 36 : 0
      }
    })

    try {
      const largeHeadings = makeHeadings(500)
      const { container } = renderWithProviders(
        <OutlineInfoPanel headings={largeHeadings} activeHeadingId="h-250" />
      )

      const ticks = container.querySelectorAll('.outline-line')
      expect(ticks).toHaveLength(MAX_COLLAPSED_OUTLINE_TICKS)
      const activeTicks = Array.from(ticks).filter(
        (el) => (el as HTMLElement).style.height === '2px'
      )
      expect(activeTicks).toHaveLength(1)

      hoverPanel(container)
      const scrollNav = screen.getByTestId('outline-virtual-scroll')
      const row1 = scrollNav.querySelector<HTMLElement>('[data-index="1"]')
      expect(row1?.style.transform).toBe('translateY(36px)')
    } finally {
      document.documentElement.style.fontSize = prevFontSize
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })

  it('scrolls the virtualized outline to keep a distant active heading in view', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const originalScrollTo = HTMLElement.prototype.scrollTo
    const scrollToSpy = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number) {
      if (typeof options === 'object' && options?.top !== undefined) {
        this.scrollTop = options.top
      }
    })
    HTMLElement.prototype.scrollTo = scrollToSpy

    try {
      const largeHeadings = makeHeadings(200)
      const { container } = renderWithProviders(
        <OutlineInfoPanel headings={largeHeadings} activeHeadingId="h-150" />
      )

      hoverPanel(container)
      const scrollNav = screen.getByTestId('outline-virtual-scroll')
      // Give jsdom realistic scroll container dimensions matching max-h-[50vh] + 200 * 24px spacer.
      Object.defineProperties(scrollNav, {
        clientHeight: { value: 320, configurable: true },
        scrollHeight: { value: 4800, configurable: true }
      })

      // Flush only the queued scroll-sync frame (not TanStack Virtual's subsequent reconcile frames).
      const pendingFrames = rafQueue.splice(0)
      act(() => {
        for (const frame of pendingFrames) frame(0)
      })

      expect(scrollToSpy).toHaveBeenCalled()
      expect(scrollNav.scrollTop).toBeGreaterThan(2000)

      fireEvent.scroll(scrollNav)
      expect(screen.getByText('Heading 150')).toBeInTheDocument()
    } finally {
      HTMLElement.prototype.scrollTo = originalScrollTo
      vi.unstubAllGlobals()
    }
  })
})
