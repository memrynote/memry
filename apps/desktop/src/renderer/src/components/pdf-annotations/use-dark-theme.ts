/**
 * Tracks whether the app root currently has the `.dark` theme class applied,
 * so PDF highlight overlays switch cleanly between light-paper and Paper F6
 * dark/night-paper contrast palettes.
 */

import { useSyncExternalStore } from 'react'

function readIsDark(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.classList.contains('dark')
}

function subscribeDarkClass(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return () => {}
  }
  const observer = new MutationObserver(onStoreChange)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class']
  })
  return () => observer.disconnect()
}

export function useDarkTheme(): boolean {
  return useSyncExternalStore(subscribeDarkClass, readIsDark, () => false)
}
