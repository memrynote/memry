import * as DialogPrimitive from '@radix-ui/react-dialog'
import { act } from '@testing-library/react'
import { vi } from 'vitest'

/**
 * Keeps a closed Radix menu mounted for its exit animation, as the app's CSS
 * does, until `endMenuFade` fires the `animationend` jsdom never fires on its own.
 */
export function holdMenuFadeOut(): void {
  // Presence matches the ended animation's name through `CSS.escape`, which jsdom lacks.
  if (typeof CSS === 'undefined' || !CSS.escape) vi.stubGlobal('CSS', { escape: (s: string) => s })
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const styles = real(el, pseudo)
    if (!el.hasAttribute('data-radix-menu-content')) return styles
    // Live, as a browser's is: Radix reads the name it captured at mount when the menu closes.
    Object.defineProperty(styles, 'animationName', {
      get: () => (el.getAttribute('data-state') === 'closed' ? 'exit' : 'enter')
    })
    return styles
  })
}

export function endMenuFade(menu: Element): void {
  const end = new Event('animationend')
  Object.defineProperty(end, 'animationName', { value: 'exit' })
  act(() => {
    menu.dispatchEvent(end)
  })
}

/** A modal confirm dialog, as a menu's Delete or Rename item opens. */
export function ConfirmDialog({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}): React.JSX.Element {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content aria-describedby={undefined}>
          <DialogPrimitive.Title>Delete?</DialogPrimitive.Title>
          <button onClick={onClose}>Confirm</button>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
