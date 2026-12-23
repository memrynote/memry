import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog, endMenuFade, holdMenuFadeOut } from '@tests/utils/menu-fade'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from './context-menu'

/**
 * Long menus must scroll rather than clip.
 *
 * A context menu is positioned against the pointer, so near the bottom of the
 * window Radix hands it very little room. Without a max-height it overflows the
 * viewport, and with `overflow-hidden` the options past the fold become
 * unreachable — no scrollbar, no keyboard path, just missing actions. The
 * available-height custom property is the budget Radix measured for that
 * placement, so pairing it with `overflow-y-auto` is what turns a clipped menu
 * into a scrolling one.
 */

const openRootMenu = (): HTMLElement => {
  fireEvent.contextMenu(screen.getByText('trigger'))
  return screen.getByTestId('content')
}

describe('ContextMenuContent', () => {
  // Regression guard: this one is already correct. It is the menu behind the
  // notes tree, tags and projects rows, so a stray `overflow-hidden` here would
  // silently swallow options on those surfaces.
  it('constrains its height and scrolls instead of clipping', () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger>trigger</ContextMenuTrigger>
        <ContextMenuContent data-testid="content">
          <ContextMenuItem>one</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )

    const content = openRootMenu()
    expect(content.className).toContain('max-h-(--radix-context-menu-content-available-height)')
    expect(content.className).toContain('overflow-y-auto')
    expect(content.className).not.toContain('overflow-hidden')
  })
})

describe('ContextMenuSubContent', () => {
  it('constrains its height and scrolls instead of clipping', () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger>trigger</ContextMenuTrigger>
        <ContextMenuContent data-testid="content">
          <ContextMenuSub>
            <ContextMenuSubTrigger>more</ContextMenuSubTrigger>
            <ContextMenuSubContent data-testid="sub-content">
              <ContextMenuItem>one</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>
    )

    openRootMenu()
    fireEvent.click(screen.getByText('more'))

    const subContent = screen.getByTestId('sub-content')
    expect(subContent.className).toContain('max-h-(--radix-context-menu-content-available-height)')
    expect(subContent.className).toContain('overflow-y-auto')
    expect(subContent.className).not.toContain('overflow-hidden')
  })
})

/**
 * An item that opens a modal dialog must leave the window clickable when the
 * dialog is answered before the menu's exit animation ends (#6908).
 */
describe('ContextMenuContent with an item that opens a dialog', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.style.pointerEvents = ''
  })

  function Host(): React.JSX.Element {
    const [open, setOpen] = useState(false)
    return (
      <>
        <ContextMenu>
          <ContextMenuTrigger>row</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem onSelect={() => setOpen(true)}>Delete</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <ConfirmDialog open={open} onClose={() => setOpen(false)} />
      </>
    )
  }

  const chooseDelete = async (user: ReturnType<typeof userEvent.setup>): Promise<Element> => {
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('row') })
    const menu = screen.getByRole('menu')
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(menu.getAttribute('data-state')).toBe('closed')
    return menu
  }

  it('restores body pointer events when the dialog closes during the fade', async () => {
    holdMenuFadeOut()
    const user = userEvent.setup()
    render(<Host />)

    const menu = await chooseDelete(user)
    await user.click(await screen.findByRole('button', { name: 'Confirm' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    endMenuFade(menu)

    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.body.style.pointerEvents).toBe('')
  })

  it('keeps the body locked while the dialog outlives the fade', async () => {
    holdMenuFadeOut()
    const user = userEvent.setup()
    render(<Host />)

    endMenuFade(await chooseDelete(user))

    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(document.body.style.pointerEvents).toBe('none')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(document.body.style.pointerEvents).toBe('')
  })
})
