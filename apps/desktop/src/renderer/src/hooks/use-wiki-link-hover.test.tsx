import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commands, events } from '../../../generated/bindings'
import { useWikiLinkHover } from './use-wiki-link-hover'

function setupLink(target = 'Daily Note') {
  const container = document.createElement('div')
  const link = document.createElement('span')
  link.setAttribute('data-wiki-link', 'true')
  link.setAttribute('data-target', target)
  link.getBoundingClientRect = vi.fn(() => ({
    top: 40,
    bottom: 60,
    left: 20,
    right: 100,
    width: 80,
    height: 20,
    x: 20,
    y: 40,
    toJSON: () => ({})
  }))
  container.appendChild(link)
  document.body.appendChild(container)
  return { container, link }
}

const previewFields = {
  emoji: null,
  iconColor: null,
  snippet: 'Preview',
  tags: [],
  createdAt: '2026-05-10T00:00:00Z',
  matchedName: null,
  cover: null,
  description: null,
  body: null
}
describe('useWikiLinkHover', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    vi.mocked(commands.notesPreviewByTitle).mockResolvedValue({
      id: 'note-1',
      title: 'Daily Note',
      path: 'notes/Daily Note.md',
      ...previewFields
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('shows a delayed preview for wiki links and dismisses on mouseout', async () => {
    const { container, link } = setupLink()
    const ref = { current: container }
    const { result } = renderHook(() => useWikiLinkHover(ref))

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(result.current.isVisible).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(result.current.preview).toEqual(
      expect.objectContaining({ id: 'note-1', title: 'Daily Note' })
    )
    expect(result.current.position).toEqual({ top: 64, left: 20, placement: 'below' })
    expect(result.current.isVisible).toBe(true)

    void act(() => link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(result.current.isVisible).toBe(false)
  })

  it('keeps the preview open while the card is hovered, then dismisses after leave', async () => {
    const { container, link } = setupLink()
    const ref = { current: container }
    const { result } = renderHook(() => useWikiLinkHover(ref))

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    act(() => result.current.handleCardMouseEnter())
    void act(() => link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(result.current.isVisible).toBe(true)

    act(() => result.current.handleCardMouseLeave())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(result.current.isVisible).toBe(false)
  })

  it('uses cached previews and places the card above when there is not enough space below', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 100, configurable: true })
    const { container, link } = setupLink('Cached')
    const ref = { current: container }
    const { result } = renderHook(() => useWikiLinkHover(ref))

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(result.current.position?.placement).toBe('above')
    expect(commands.notesPreviewByTitle).toHaveBeenCalledTimes(1)

    void act(() => container.dispatchEvent(new Event('scroll', { bubbles: true })))
    expect(result.current.isVisible).toBe(false)

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(commands.notesPreviewByTitle).toHaveBeenCalledTimes(1)
    expect(result.current.isVisible).toBe(true)
  })

  it('re-renders nothing when a scroll arrives with no preview open', () => {
    const { container } = setupLink()
    const ref = { current: container }
    let renders = 0
    renderHook(() => {
      renders++
      return useWikiLinkHover(ref)
    })

    const baseline = renders
    // One act() per event so React cannot batch them into a single render.
    for (let i = 0; i < 5; i++) {
      void act(() => container.dispatchEvent(new Event('scroll', { bubbles: true })))
    }

    expect(renders).toBe(baseline)
  })

  it('hides an open preview on scroll, then stops re-rendering', async () => {
    const { container, link } = setupLink()
    const ref = { current: container }
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return useWikiLinkHover(ref)
    })

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(result.current.isVisible).toBe(true)

    void act(() => container.dispatchEvent(new Event('scroll', { bubbles: true })))
    expect(result.current.isVisible).toBe(false)

    // One more scroll to absorb React's render-phase bailout: right after a real
    // update it re-renders this component once before it can compare eagerly.
    void act(() => container.dispatchEvent(new Event('scroll', { bubbles: true })))
    const settled = renders

    for (let i = 0; i < 5; i++) {
      void act(() => container.dispatchEvent(new Event('scroll', { bubbles: true })))
    }

    expect(renders).toBe(settled)
    expect(result.current.isVisible).toBe(false)
  })

  it('cancels an armed preview on scroll so no card pops up over scrolled content', async () => {
    const { container, link } = setupLink()
    const ref = { current: container }
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return useWikiLinkHover(ref)
    })

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })

    const baseline = renders
    void act(() => container.dispatchEvent(new Event('scroll', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(commands.notesPreviewByTitle).not.toHaveBeenCalled()
    expect(result.current.isVisible).toBe(false)
    expect(renders).toBe(baseline)
  })

  it('ignores missing targets, stale async results, and service failures', async () => {
    const { container, link } = setupLink('')
    const ref = { current: container }
    const { result } = renderHook(() => useWikiLinkHover(ref))

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(commands.notesPreviewByTitle).not.toHaveBeenCalled()

    link.setAttribute('data-target', 'Broken')
    vi.mocked(commands.notesPreviewByTitle).mockRejectedValueOnce(new Error('ipc failed'))
    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(result.current.isVisible).toBe(false)
  })

  it('shows the not-found card for a target that resolves to nothing', async () => {
    vi.mocked(commands.notesPreviewByTitle).mockResolvedValue(null)
    vi.mocked(commands.notesResolveTitles).mockResolvedValue({ Ghost: null })
    const { container, link } = setupLink('Ghost')
    const ref = { current: container }
    const { result } = renderHook(() => useWikiLinkHover(ref))

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(result.current.isVisible).toBe(true)
    expect(result.current.preview).toBeNull()
    expect(result.current.missingTarget).toBe('Ghost')
  })

  it('shows no card for a non-markdown file that exists', async () => {
    vi.mocked(commands.notesPreviewByTitle).mockResolvedValue(null)
    vi.mocked(commands.notesResolveTitles).mockResolvedValue({
      'photo.png': { id: 'fil_1', path: 'photo.png' }
    })
    const { container, link } = setupLink('photo.png')
    const ref = { current: container }
    const { result } = renderHook(() => useWikiLinkHover(ref))

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(result.current.isVisible).toBe(false)
    expect(result.current.missingTarget).toBeNull()
  })

  it('drops the cached negative on notes:created so the next hover re-asks', async () => {
    vi.mocked(commands.notesPreviewByTitle).mockResolvedValue(null)
    vi.mocked(commands.notesResolveTitles).mockResolvedValue({ Ghost: null })
    const { container, link } = setupLink('Ghost')
    const ref = { current: container }
    const { result } = renderHook(() => useWikiLinkHover(ref))

    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(result.current.missingTarget).toBe('Ghost')
    expect(commands.notesPreviewByTitle).toHaveBeenCalledTimes(1)

    // The note gets created (this window or another device): drop the cache.
    vi.mocked(commands.notesPreviewByTitle).mockResolvedValue({
      ...previewFields,
      id: 'nte_ghost',
      title: 'Ghost',
      path: 'Ghost.md'
    })
    const note = {
      id: 'nte_ghost',
      path: 'Ghost.md',
      title: 'Ghost',
      created: 0,
      modified: 0,
      tags: [],
      wordCount: 0,
      emoji: null,
      iconColor: null,
      localOnly: false
    }
    act(() => {
      for (const [notify] of vi.mocked(events.noteCreatedEvent.listen).mock.calls)
        notify({ event: 'note-created-event', id: 1, payload: { note, source: 'external' } })
    })

    void act(() => container.dispatchEvent(new Event('scroll', { bubbles: true })))
    void act(() => link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

    expect(commands.notesPreviewByTitle).toHaveBeenCalledTimes(2)
    expect(result.current.missingTarget).toBeNull()
    expect(result.current.preview).toEqual(expect.objectContaining({ id: 'nte_ghost' }))
  })
})
