import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

import { commands } from '../../../generated/bindings'
import { useNativeEditMenu } from './native-edit-menu'

vi.mock('../services/writing-tools-service', () => ({ spellingFor: async () => null }))

function mount(platform: string): () => void {
  document.documentElement.setAttribute('data-platform', platform)
  const { unmount } = renderHook(() => useNativeEditMenu())
  return unmount
}

/** Right-clicks `target` and says whether the engine's own menu was cancelled. */
function rightClick(target: Element): boolean {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

function place(html: string): HTMLElement {
  document.body.innerHTML = html
  const hit = document.querySelector('[data-hit]')
  if (!hit) throw new Error('fixture has no [data-hit]')
  return hit as HTMLElement
}

afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-platform')
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'queryCommandEnabled')
})

describe('page context menu', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    it(`cancels the engine menu on a blank part of the page on ${platform}`, () => {
      mount(platform)
      expect(rightClick(place('<main><div data-hit>Board</div></main>'))).toBe(true)
      expect(rightClick(place('<header><svg data-hit></svg></header>'))).toBe(true)
    })
  }

  it.each([
    ['an input', '<input data-hit />'],
    ['a textarea', '<textarea data-hit></textarea>'],
    ['editable text', '<div contenteditable="true"><span data-hit>x</span></div>'],
    ['the note editor', '<div class="ProseMirror"><p data-hit>x</p></div>'],
    ['a link', '<a href="https://example.com"><span data-hit>x</span></a>'],
    ['an image', '<img data-hit alt="" />']
  ])('leaves the engine menu over %s', (_, html) => {
    mount('darwin')
    expect(rightClick(place(html))).toBe(false)
  })

  it('leaves the engine menu while text is selected, for Copy and Look Up', () => {
    mount('darwin')
    const hit = place('<p data-hit>Selected words</p>')
    const range = document.createRange()
    range.selectNodeContents(hit)
    window.getSelection()?.addRange(range)
    expect(rightClick(hit)).toBe(false)
  })

  it('keeps the Linux edit menu over a text field', async () => {
    const show = vi.spyOn(commands, 'shellShowContextMenu').mockResolvedValue(null)
    // jsdom has no execCommand family; the menu reads each item's enabled flag from it.
    Object.defineProperty(document, 'queryCommandEnabled', {
      value: () => true,
      configurable: true
    })
    mount('linux')
    expect(rightClick(place('<input data-hit />'))).toBe(true)
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1))
  })

  it('stops cancelling once unmounted', () => {
    mount('darwin')()
    expect(rightClick(place('<div data-hit>Board</div>'))).toBe(false)
  })
})
