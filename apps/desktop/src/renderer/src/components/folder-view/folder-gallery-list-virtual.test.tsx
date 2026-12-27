import type React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NoteWithProperties } from '@memry/contracts/folder-view-api'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from '@/lib/active-locale'
import {
  FolderGalleryView,
  GALLERY_CARD_GAP,
  computeGalleryColumnCount
} from './folder-gallery-view'
import { FolderListView } from './folder-list-view'
import { focusNoteElement, formatRelative, formatWordCount } from './note-card-pieces'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

vi.mock('@/hooks/use-tab-scroll-restore', () => ({
  useTabScrollRestore: () => undefined
}))

vi.mock('@/hooks/use-vault', () => ({
  useVault: () => ({ status: { path: '/vault' } })
}))

let lastTriggerOnContextMenu: ((e: React.MouseEvent) => void) | undefined

vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuTrigger: ({
    children,
    onContextMenu
  }: {
    children: React.ReactNode
    onContextMenu?: (e: React.MouseEvent) => void
  }) => {
    lastTriggerOnContextMenu = onContextMenu
    return <>{children}</>
  },
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="context-menu">{children}</div>
  ),
  ContextMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
  ContextMenuShortcut: ({ children }: { children: React.ReactNode }) => <span>{children}</span>
}))

function makeNotes(count: number): NoteWithProperties[] {
  const baseMs = Date.parse('2026-01-15T12:00:00.000Z')
  return Array.from({ length: count }, (_, i) => ({
    id: `note-${i}`,
    path: `Folder/note-${i}.md`,
    title: `Note ${i}`,
    emoji: i % 2 === 0 ? '📝' : null,
    folder: 'Folder',
    tags: i % 3 === 0 ? ['work', 'alpha'] : ['personal'],
    created: new Date(baseMs - i * 86_400_000).toISOString(),
    modified: new Date(baseMs - i * 86_400_000).toISOString(),
    wordCount: 100 + i * 13,
    properties: {}
  }))
}

interface ControllableResizeObserver {
  trigger: (width: number, height: number) => void
  restore: () => void
}

function installControllableResizeObserver(): ControllableResizeObserver {
  const Original = globalThis.ResizeObserver
  const callbacks = new Set<{ cb: ResizeObserverCallback; targets: Set<Element> }>()

  class FakeResizeObserver {
    private record: { cb: ResizeObserverCallback; targets: Set<Element> }
    constructor(cb: ResizeObserverCallback) {
      this.record = { cb, targets: new Set() }
      callbacks.add(this.record)
    }
    observe(target: Element): void {
      this.record.targets.add(target)
    }
    unobserve(target: Element): void {
      this.record.targets.delete(target)
    }
    disconnect(): void {
      this.record.targets.clear()
      callbacks.delete(this.record)
    }
  }

  globalThis.ResizeObserver = FakeResizeObserver

  return {
    trigger(width: number, height: number) {
      act(() => {
        for (const { cb, targets } of callbacks) {
          const entries = Array.from(targets).map(
            (target) =>
              ({
                target,
                contentRect: { width, height },
                borderBoxSize: [{ inlineSize: width, blockSize: height }],
                contentBoxSize: [{ inlineSize: width, blockSize: height }]
              }) as unknown as ResizeObserverEntry
          )
          if (entries.length > 0) cb(entries, {} as ResizeObserver)
        }
      })
    },
    restore() {
      globalThis.ResizeObserver = Original
    }
  }
}

function setScrollerDimensions(el: HTMLElement, width: number, height: number): void {
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: width })
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: height })
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: width })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: height })
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get() {
      const child = el.firstElementChild as HTMLElement | null
      const childH = child ? Number.parseFloat(child.style.height) || 0 : 0
      return Math.max(height, childH)
    }
  })
  el.scrollTo = ((arg: ScrollToOptions | number, y?: number) => {
    const nextTop = typeof arg === 'number' ? (y ?? arg) : (arg?.top ?? 0)
    el.scrollTop = nextTop
    el.dispatchEvent(new Event('scroll'))
  }) as typeof el.scrollTo
}

describe('FolderListView & FolderGalleryView virtualization', () => {
  let restoreObserver: (() => void) | null = null

  afterEach(() => {
    restoreObserver?.()
    restoreObserver = null
    lastTriggerOnContextMenu = undefined
    setActiveLocale(FALLBACK_LOCALE)
    document.documentElement.removeAttribute('dir')
    document.documentElement.removeAttribute('data-reduce-motion')
  })

  it('renders empty states for 0 notes in list and gallery', () => {
    const listRender = render(
      <FolderListView notes={[]} tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
    )
    expect(screen.getByText('No notes in this folder')).toBeInTheDocument()
    listRender.unmount()

    const galleryRender = render(
      <FolderGalleryView notes={[]} tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
    )
    expect(screen.getByText('No notes in this folder')).toBeInTheDocument()
    galleryRender.unmount()
  })

  it.each([1, 10])('renders small dataset (%i notes) accurately in list and gallery', (n) => {
    const notes = makeNotes(n)

    const listRender = render(
      <FolderListView notes={notes} tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
    )
    expect(listRender.container.querySelectorAll('[data-note-id]')).toHaveLength(n)
    expect(screen.getByText('Note 0')).toBeInTheDocument()
    expect(screen.getByText(`Note ${n - 1}`)).toBeInTheDocument()
    listRender.unmount()

    const galleryRender = render(
      <FolderGalleryView notes={notes} tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
    )
    expect(galleryRender.container.querySelectorAll('[data-note-id]')).toHaveLength(n)
    expect(screen.getByText('Note 0')).toBeInTheDocument()
    expect(screen.getByText(`Note ${n - 1}`)).toBeInTheDocument()
    galleryRender.unmount()
  })

  it.each([200, 2000, 5000])(
    'windows %i notes with O(1) DOM cards/rows and a single hoisted context menu',
    (n) => {
      const notes = makeNotes(n)
      const onDelete = vi.fn()

      const listRender = render(
        <FolderListView
          notes={notes}
          density="compact"
          tagMetaMap={new Map()}
          onNoteOpen={vi.fn()}
          rowActions={{ onDelete }}
        />
      )
      const listMounted = listRender.container.querySelectorAll('[data-note-id]').length
      expect(listMounted).toBeGreaterThan(0)
      expect(listMounted).toBeLessThan(60)
      expect(screen.getAllByTestId('context-menu')).toHaveLength(1)
      listRender.unmount()

      const galleryRender = render(
        <FolderGalleryView
          notes={notes}
          tagMetaMap={new Map()}
          onNoteOpen={vi.fn()}
          rowActions={{ onDelete }}
        />
      )
      const galleryMounted = galleryRender.container.querySelectorAll('[data-note-id]').length
      expect(galleryMounted).toBeGreaterThan(0)
      expect(galleryMounted).toBeLessThan(60)
      expect(screen.getAllByTestId('context-menu')).toHaveLength(1)
      galleryRender.unmount()
    }
  )

  it('reflows FolderGalleryView column count across narrow and wide resizes', () => {
    expect(computeGalleryColumnCount(0)).toBe(3)
    expect(computeGalleryColumnCount(200)).toBe(1)
    expect(computeGalleryColumnCount(272)).toBe(1)
    expect(computeGalleryColumnCount(559)).toBe(1)
    expect(computeGalleryColumnCount(560)).toBe(2)
    expect(computeGalleryColumnCount(848)).toBe(3)
    expect(computeGalleryColumnCount(1136)).toBe(4)

    const ro = installControllableResizeObserver()
    restoreObserver = ro.restore

    const notes = makeNotes(200)
    const { container } = render(
      <FolderGalleryView notes={notes} tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
    )

    // Narrow viewport (1 column)
    ro.trigger(300, 720)
    const firstRowNarrow = container.querySelector('[data-index="0"]')
    expect(firstRowNarrow?.querySelectorAll('[data-note-id]')).toHaveLength(1)

    // Wide viewport (4 columns: 1164px fits 4 * 272 + 3 * 16 = 1136)
    ro.trigger(1164, 720)
    const firstRowWide = container.querySelector('[data-index="0"]')
    expect(firstRowWide?.querySelectorAll('[data-note-id]')).toHaveLength(4)
  })

  it('scrolls to a deep virtualized item and targets that item in the hoisted context menu', () => {
    const ro = installControllableResizeObserver()
    restoreObserver = ro.restore
    const notes = makeNotes(2000)
    const onDelete = vi.fn()

    const { container, unmount } = render(
      <FolderListView
        notes={notes}
        density="compact"
        tagMetaMap={new Map()}
        onNoteOpen={vi.fn()}
        rowActions={{ onDelete }}
      />
    )
    const menu = container.querySelector('.overflow-auto') as HTMLElement | null
    if (!menu) throw new Error('list scroller not found')
    setScrollerDimensions(menu, 900, 720)
    ro.trigger(900, 720)

    // Scroll to row #1500 (1500 * 32 = 48000px)
    act(() => {
      menu.scrollTop = 1500 * 32
      fireEvent.scroll(menu)
    })

    const targetRow = container.querySelector('[data-note-id="note-1500"]')
    expect(targetRow).not.toBeNull()
    expect(container.querySelector('[data-note-id="note-0"]')).toBeNull()

    fireEvent.contextMenu(targetRow!)
    fireEvent.click(screen.getByText('delete2'))
    expect(onDelete).toHaveBeenCalledWith(['note-1500'])

    // Right-clicking empty container whitespace suppresses the Radix trigger
    const emptyEvent = {
      target: menu,
      preventDefault: vi.fn()
    } as unknown as React.MouseEvent
    lastTriggerOnContextMenu?.(emptyEvent)
    expect(emptyEvent.preventDefault).toHaveBeenCalledTimes(1)
    unmount()

    // Same verification for FolderGalleryView
    const onDeleteGallery = vi.fn()
    const gallery = render(
      <FolderGalleryView
        notes={notes}
        tagMetaMap={new Map()}
        onNoteOpen={vi.fn()}
        rowActions={{ onDelete: onDeleteGallery }}
      />
    )
    const scroller = gallery.container.querySelector('.overflow-auto') as HTMLElement | null
    if (!scroller) throw new Error('gallery scroller not found')
    setScrollerDimensions(scroller, 1200, 720)
    ro.trigger(1164, 720) // 4 columns -> note-1200 is row 300

    act(() => {
      scroller.scrollTop = 300 * (204 + 16)
      fireEvent.scroll(scroller)
    })

    const targetCard = gallery.container.querySelector('[data-note-id="note-1200"]')
    expect(targetCard).not.toBeNull()
    expect(gallery.container.querySelector('[data-note-id="note-0"]')).toBeNull()

    fireEvent.contextMenu(targetCard!)
    fireEvent.click(screen.getByText('delete2'))
    expect(onDeleteGallery).toHaveBeenCalledWith(['note-1200'])
  })

  it('supports keyboard navigation across virtualized items, RTL direction, and End jump', () => {
    const ro = installControllableResizeObserver()
    restoreObserver = ro.restore
    const notes = makeNotes(200)

    // List keyboard navigation including End jump to offscreen virtualized row
    const list = render(
      <FolderListView notes={notes} density="compact" tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
    )
    const menu = list.container.querySelector('.overflow-auto') as HTMLElement
    setScrollerDimensions(menu, 900, 320)
    ro.trigger(900, 320)

    const row0 = list.container.querySelector('[data-note-id="note-0"]') as HTMLElement
    row0.focus()
    fireEvent.keyDown(row0, { key: 'ArrowDown' })
    expect(document.activeElement?.getAttribute('data-note-id')).toBe('note-1')

    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement?.getAttribute('data-note-id')).toBe('note-199')

    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement?.getAttribute('data-note-id')).toBe('note-0')
    list.unmount()

    // Gallery RTL keyboard navigation: ArrowLeft advances forward in RTL
    document.documentElement.dir = 'rtl'
    const gallery = render(
      <FolderGalleryView notes={notes} tagMetaMap={new Map()} onNoteOpen={vi.fn()} />
    )
    const scroller = gallery.container.querySelector('.overflow-auto') as HTMLElement
    setScrollerDimensions(scroller, 900, 720)
    ro.trigger(864, 720) // 3 columns

    const card0 = gallery.container.querySelector('[data-note-id="note-0"]') as HTMLElement
    card0.focus()
    fireEvent.keyDown(card0, { key: 'ArrowLeft' })
    expect(document.activeElement?.getAttribute('data-note-id')).toBe('note-1')

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement?.getAttribute('data-note-id')).toBe('note-4')

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement?.getAttribute('data-note-id')).toBe('note-3')
  })

  it('measures taller custom-font-size rows without overlap and updates height on density toggle', () => {
    const notes = makeNotes(20)
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute('data-index')) {
          return {
            x: 0,
            y: 0,
            width: 900,
            height: 56,
            top: 0,
            right: 900,
            bottom: 56,
            left: 0,
            toJSON: () => ({})
          }
        }
        return {
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          toJSON: () => ({})
        }
      })

    try {
      const { container, rerender } = render(
        <FolderListView
          notes={notes}
          density="comfortable"
          tagMetaMap={new Map()}
          onNoteOpen={vi.fn()}
        />
      )
      const row1 = container.querySelector('[data-index="1"]') as HTMLElement | null
      expect(row1?.style.transform).toBe('translateY(56px)')

      // Restore normal height and verify density toggle adjusts spacer height
      rectSpy.mockRestore()
      rerender(
        <FolderListView
          notes={notes}
          density="compact"
          tagMetaMap={new Map()}
          onNoteOpen={vi.fn()}
        />
      )
      const spacer = container.querySelector('[role="list"]') as HTMLElement
      expect(spacer.style.height).toBe(`${20 * 32}px`)
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('matches native Intl output exactly for cached formatRelative and formatWordCount across locales', () => {
    expect(formatRelative('invalid-date')).toBe('')
    expect(formatRelative(new Date(Date.now() - 10_000).toISOString())).toBe('now')
    expect(formatRelative(new Date(Date.now() - 15 * 60_000).toISOString())).toBe('15m ago')
    expect(formatRelative(new Date(Date.now() - 5 * 3_600_000).toISOString())).toBe('5h ago')
    expect(formatRelative(new Date(Date.now() - 3 * 86_400_000).toISOString())).toBe('3d ago')

    const olderDates = [
      '2026-01-15T12:00:00.000Z',
      '2025-11-03T08:30:00.000Z',
      '2024-06-21T18:00:00.000Z'
    ]
    const counts = [0, 7, 1234, 987654]

    for (const locale of ['en', 'tr', 'ja'] as const) {
      setActiveLocale(locale)
      for (const iso of olderDates) {
        expect(formatRelative(iso)).toBe(
          new Date(iso).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
        )
      }
      for (const c of counts) {
        expect(formatWordCount(c)).toBe(`${c.toLocaleString(locale)}w`)
      }
    }
  })

  it('triggers onLoadMore on scroll near bottom in both views and on widen reflow in FolderGalleryView', () => {
    const ro = installControllableResizeObserver()
    restoreObserver = ro.restore

    // 1. Scroll near bottom in FolderListView
    const onLoadMoreList = vi.fn()
    const listNotes = makeNotes(100)
    const list = render(
      <FolderListView
        notes={listNotes}
        density="compact"
        tagMetaMap={new Map()}
        onNoteOpen={vi.fn()}
        hasMore
        onLoadMore={onLoadMoreList}
      />
    )
    const menu = list.container.querySelector('.overflow-auto') as HTMLElement
    setScrollerDimensions(menu, 900, 600)
    ro.trigger(900, 600)
    expect(onLoadMoreList).not.toHaveBeenCalled()

    act(() => {
      menu.scrollTop = 100 * 32 - 600 - 100
      fireEvent.scroll(menu)
    })
    expect(onLoadMoreList).toHaveBeenCalledTimes(1)
    list.unmount()

    // 2. Scroll near bottom + widen-to-more-columns fill in FolderGalleryView
    const onLoadMoreGallery = vi.fn()
    const galleryNotes = makeNotes(15)
    const gallery = render(
      <FolderGalleryView
        notes={galleryNotes}
        tagMetaMap={new Map()}
        onNoteOpen={vi.fn()}
        hasMore
        onLoadMore={onLoadMoreGallery}
      />
    )
    const scroller = gallery.container.querySelector('.overflow-auto') as HTMLElement
    setScrollerDimensions(scroller, 300, 600)
    // Narrow: 1 column -> 15 rows -> totalSize = 15 * 204 + 14 * 16 = 3284 > 600 + 300
    ro.trigger(300, 600)
    expect(onLoadMoreGallery).not.toHaveBeenCalled()

    // Scroll near bottom triggers onLoadMore
    act(() => {
      scroller.scrollTop = scroller.scrollHeight - 600 - 100
      fireEvent.scroll(scroller)
    })
    expect(onLoadMoreGallery).toHaveBeenCalledTimes(1)
    onLoadMoreGallery.mockClear()

    // Reset scrollTop to top and widen to 5 columns (1500px): 15 notes -> 3 rows -> totalSize = 644 <= 600 + 300
    scroller.scrollTop = 0
    setScrollerDimensions(scroller, 1500, 600)
    ro.trigger(1500, 600)
    expect(onLoadMoreGallery).toHaveBeenCalledTimes(1)
  })

  it('pins gallery row horizontal gap to GALLERY_CARD_GAP, exposes ARIA setsize/posinset, guards nested TagChip Enter/Space, and focuses special note IDs safely', () => {
    const onNoteOpen = vi.fn()
    const notes = makeNotes(5)
    notes[0] = { ...notes[0], id: 'weird\\"id\nwith\\chars', tags: ['work'] }

    const gallery = render(
      <FolderGalleryView
        notes={notes}
        tagMetaMap={new Map()}
        onNoteOpen={onNoteOpen}
        onTagClick={vi.fn()}
      />
    )
    const galleryRow = gallery.container.querySelector('[role="listitem"]') as HTMLElement
    expect(galleryRow.style.gap).toBe(`${GALLERY_CARD_GAP}px`)
    expect(galleryRow.getAttribute('aria-setsize')).toBe('2')
    expect(galleryRow.getAttribute('aria-posinset')).toBe('1')

    // Nested TagChip Enter/Space must not open the card
    const tagButton = screen.getAllByText('work')[0]
    fireEvent.keyDown(tagButton, { key: 'Enter' })
    fireEvent.keyDown(tagButton, { key: ' ' })
    expect(onNoteOpen).not.toHaveBeenCalled()

    // Direct DOM match handles quotes, backslashes, and newlines without CSS selector escaping
    expect(focusNoteElement(gallery.container, 'weird\\"id\nwith\\chars')).toBe(true)
    expect(document.activeElement?.getAttribute('data-note-id')).toBe('weird\\"id\nwith\\chars')
    gallery.unmount()

    // List ARIA setsize/posinset and nested TagChip Enter/Space guard
    const list = render(
      <FolderListView
        notes={notes}
        tagMetaMap={new Map()}
        onNoteOpen={onNoteOpen}
        onTagClick={vi.fn()}
      />
    )
    const listItem = list.container.querySelector('[role="listitem"]') as HTMLElement
    expect(listItem.getAttribute('aria-setsize')).toBe('5')
    expect(listItem.getAttribute('aria-posinset')).toBe('1')

    const listTag = screen.getAllByText('work')[0]
    fireEvent.keyDown(listTag, { key: 'Enter' })
    fireEvent.keyDown(listTag, { key: ' ' })
    expect(onNoteOpen).not.toHaveBeenCalled()
  })
})
