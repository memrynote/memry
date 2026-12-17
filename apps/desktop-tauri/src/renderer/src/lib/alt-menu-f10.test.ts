import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useAltMenuToggle } from './alt-menu'

// Exercise the generated commands, not the shared bindings mock in setup-dom.ts.
vi.unmock('../../../generated/bindings')

afterEach(() => {
  clearMocks()
  vi.useRealTimers()
  document.documentElement.removeAttribute('data-platform')
})

function listen(platform: string) {
  vi.useFakeTimers()
  const requests: string[] = []
  mockIPC((command) => {
    requests.push(command)
    return false
  })
  document.documentElement.setAttribute('data-platform', platform)
  renderHook(() => useAltMenuToggle())
  return requests
}

function dispatch(type: 'keydown' | 'keyup', init: KeyboardEventInit) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  document.body.dispatchEvent(event)
  return event
}

const f10 = { key: 'F10', code: 'F10' }
const alt = { key: 'Alt', code: 'AltLeft' }

it.each(['tap', 'hold'])('requests the Windows app menu once per bare F10 %s', async (press) => {
  const requests = listen('win32')
  dispatch('keydown', f10)
  if (press === 'hold') dispatch('keydown', { ...f10, repeat: true })
  dispatch('keyup', f10)
  await vi.runAllTimersAsync()
  expect(requests).toEqual(['menu_toggle_alt'])
})

it('requests the Windows app menu once on bare Alt release', async () => {
  const requests = listen('win32')
  dispatch('keydown', { ...alt, altKey: true })
  expect(requests).toEqual([])
  dispatch('keyup', alt)
  await vi.runAllTimersAsync()
  expect(requests).toEqual(['menu_toggle_alt'])
})

it.each<[string, string, KeyboardEventInit]>([
  ['Shift+F10', 'win32', { ...f10, shiftKey: true }],
  ['Ctrl+F10', 'win32', { ...f10, ctrlKey: true }],
  ['Meta+F10', 'win32', { ...f10, metaKey: true }],
  ['Alt+F10', 'win32', { ...f10, altKey: true }],
  ['Alt+Space', 'win32', { key: ' ', code: 'Space', altKey: true }],
  ['F10', 'linux', f10],
  ['F10', 'darwin', f10]
])('leaves %s alone on %s', async (_, platform, key) => {
  const requests = listen(platform)
  if (key.altKey) dispatch('keydown', { ...alt, altKey: true })
  const onTarget = vi.fn()
  document.body.addEventListener('keydown', onTarget)
  const down = dispatch('keydown', key)
  document.body.removeEventListener('keydown', onTarget)
  dispatch('keyup', key)
  if (key.altKey) dispatch('keyup', alt)
  await vi.runAllTimersAsync()
  expect(onTarget).toHaveBeenCalledOnce()
  expect(down.defaultPrevented).toBe(false)
  expect(requests).toEqual([])
})
