import { useEffect, useRef, type PointerEventHandler } from 'react'

interface ItemPointerProps {
  onPointerMove?: PointerEventHandler<HTMLDivElement>
  onPointerLeave?: PointerEventHandler<HTMLDivElement>
}

function preventWhileMenuCloses(
  handler: PointerEventHandler<HTMLDivElement> | undefined
): PointerEventHandler<HTMLDivElement> {
  return (event) => {
    handler?.(event)
    const menu = event.currentTarget.closest('[data-radix-menu-content]')
    if (menu?.getAttribute('data-state') === 'closed') event.preventDefault()
  }
}

/**
 * Radix keeps a chosen menu mounted for its exit animation, and its items keep
 * answering the pointer. A move focuses the item and a leave focuses the menu,
 * which takes focus from whatever the item just opened. A popover such as the
 * icon picker reads that as an outside interaction and closes (#2340). Radix
 * skips its own item handler for a default-prevented event, so this makes the
 * fading menu inert. The `data-[state=closed]:pointer-events-none` class on the
 * content cannot, because a modal menu's DismissableLayer holds an inline
 * `pointer-events: auto` there until it unmounts.
 */
export function inertWhileMenuCloses<P extends ItemPointerProps>(props: P): P {
  return {
    ...props,
    onPointerMove: preventWhileMenuCloses(props.onPointerMove),
    onPointerLeave: preventWhileMenuCloses(props.onPointerLeave)
  }
}

const OPEN_MODAL_LAYER = ['dialog', 'alertdialog', 'menu', 'listbox']
  .map((role) => `[role="${role}"][data-state="open"]`)
  .join(',')

/**
 * A modal menu sets `body { pointer-events: none }` through Radix's
 * DismissableLayer, and Radix restores it only from a layer that still disables
 * outside pointer events when it unmounts. A chosen menu stops disabling them
 * at once but stays registered while it fades out. When its item opens a modal
 * dialog and the dialog closes before the fade ends, the dialog sees the menu
 * still registered and skips the restore, and the menu skips it on unmount
 * because it no longer disables. The body keeps `pointer-events: none` and the
 * whole window ignores the mouse until a reload (#6908).
 *
 * Rendered inside the menu content, this unmounts after the content's layer,
 * so its cleanup sees Radix's final state. It puts back the value the body had
 * before the menu opened when no open modal layer remains to need the lock.
 */
export function ReleaseBodyPointerEvents(): null {
  // Read on the first render, before Radix's own effect locks the body on open.
  const before = useRef(document.body.style.pointerEvents)
  useEffect(() => {
    const unlocked = before.current
    return () => {
      const { style } = document.body
      if (style.pointerEvents !== 'none' || unlocked === 'none') return
      if (document.querySelector(OPEN_MODAL_LAYER)) return
      style.pointerEvents = unlocked
    }
  }, [])
  return null
}
