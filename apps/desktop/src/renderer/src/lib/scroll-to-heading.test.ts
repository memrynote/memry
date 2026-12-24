import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scrollToHeadingBlock, scrollToHeadingWhenReady } from './scroll-to-heading'

let container: HTMLDivElement
let heading: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  heading = document.createElement('div')
  heading.dataset.id = 'h1'
  heading.scrollIntoView = vi.fn()
  container.append(heading)
  document.body.append(container)
})

afterEach(() => {
  container.remove()
  document.documentElement.removeAttribute('data-reduce-motion')
  vi.useRealTimers()
})

function scrollWhenReady(smooth: boolean): void {
  vi.useFakeTimers()
  scrollToHeadingWhenReady({
    getContainer: () => container,
    getHeadingId: () => 'h1',
    smooth,
    timeoutMs: 1000,
    onSettled: () => {}
  })
  vi.advanceTimersToNextFrame()
}

describe('scrollToHeadingBlock', () => {
  it('scrolls smoothly when smooth is requested and motion is not reduced', () => {
    expect(scrollToHeadingBlock(container, 'h1', { smooth: true })).toBe(true)
    expect(heading.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'start' })
  })

  it("jumps under the app's Reduce motion setting even when smooth is requested", () => {
    document.documentElement.setAttribute('data-reduce-motion', 'on')
    scrollToHeadingBlock(container, 'h1', { smooth: true })
    expect(heading.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'start' })
  })

  it('jumps when smooth is not requested', () => {
    scrollToHeadingBlock(container, 'h1', { smooth: false })
    expect(heading.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'start' })
  })
})

describe('scrollToHeadingWhenReady', () => {
  it('scrolls smoothly when smooth is requested and motion is not reduced', () => {
    scrollWhenReady(true)
    expect(heading.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth', block: 'start' })
  })

  it("jumps under the app's Reduce motion setting even when smooth is requested", () => {
    document.documentElement.setAttribute('data-reduce-motion', 'on')
    scrollWhenReady(true)
    expect(heading.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto', block: 'start' })
  })
})
