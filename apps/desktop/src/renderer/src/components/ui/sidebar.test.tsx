import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Activity } from 'react'
import { getI18n } from 'react-i18next'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useCommandDispatcher } from '@/commands'
import { isMac } from '@/hooks/use-keyboard-shortcuts-base'
import { __setShortcutOverridesForTests } from '@/lib/shortcut-bindings'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar
} from './sidebar'

const mocks = vi.hoisted(() => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => mocks.logger
}))

function SidebarStateProbe({ onRender }: { onRender?: () => void }): React.JSX.Element {
  onRender?.()
  const { state } = useSidebar()
  return <div data-testid="sidebar-state">{state}</div>
}

function getSidebarWrapperWidth(container: HTMLElement): string {
  const wrapper = container.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')
  return wrapper?.style.getPropertyValue('--sidebar-width') ?? ''
}

function sidebarToggleShortcutInit(): KeyboardEventInit {
  return isMac ? { metaKey: true } : { ctrlKey: true }
}

function setWindowWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width
  })
}

// The keystrokes reach the sidebar through the app's one command dispatcher.
let dispatcher: { unmount: () => void }

describe('SidebarProvider shortcuts', () => {
  beforeEach(() => {
    localStorage.clear()
    setWindowWidth(1024)
    dispatcher = renderHook(() => useCommandDispatcher())
  })

  afterEach(() => {
    dispatcher.unmount()
    vi.restoreAllMocks()
    act(() => {
      __setShortcutOverridesForTests({})
    })
  })

  it('toggles the desktop sidebar with Meta/Ctrl+B', () => {
    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('expanded')

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('expanded')
  })

  it('leaves Meta/Ctrl+B to the editor while the caret is in rich text', () => {
    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
        <div
          data-testid="rich-text"
          contentEditable="true"
          suppressContentEditableWarning
          tabIndex={-1}
        />
      </SidebarProvider>
    )

    const editor = screen.getByTestId('rich-text')
    editor.focus()

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    // Bold owns the chord here — the sidebar must not move too.
    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('expanded')

    editor.blur()
    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')
  })

  it('toggles on a rebound chord and ignores the replaced one', () => {
    __setShortcutOverridesForTests({
      'view.toggleSidebar': { key: 'b', modifiers: { alt: true } }
    })

    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('expanded')

    fireEvent.keyDown(window, { key: 'b', altKey: true })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')
  })

  it('collapses the desktop sidebar when a resize drag passes below the minimum width', () => {
    const { container } = render(
      <SidebarProvider defaultOpen>
        <Sidebar side="left">
          <SidebarRail />
        </Sidebar>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    const rail = container.querySelector<HTMLButtonElement>('[data-sidebar="rail"]')
    expect(rail).not.toBeNull()

    fireEvent.mouseDown(rail!, { clientX: 256 })
    fireEvent.mouseMove(document, { clientX: 10 })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')
    expect(getSidebarWrapperWidth(container)).toBe('171px')
    expect(localStorage.getItem('sidebar_width')).toBe('171')

    fireEvent.mouseUp(document)
  })

  it('widens the left sidebar when its rail is dragged outward in RTL', () => {
    // In RTL the left sidebar sits at the inline start, the physical right edge,
    // so outward is toward smaller clientX.
    vi.spyOn(getI18n(), 'dir').mockReturnValue('rtl')
    const { container } = render(
      <SidebarProvider defaultOpen>
        <Sidebar side="left">
          <SidebarRail />
        </Sidebar>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    const rail = container.querySelector<HTMLButtonElement>('[data-sidebar="rail"]')
    expect(rail).not.toBeNull()

    fireEvent.mouseDown(rail!, { clientX: 700 })
    fireEvent.mouseMove(document, { clientX: 660 })
    fireEvent.mouseUp(document)

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('expanded')
    expect(getSidebarWrapperWidth(container)).toBe('296px')
    expect(localStorage.getItem('sidebar_width')).toBe('296')
  })

  it('updates --sidebar-width imperatively during drag with zero child re-renders and persists on mouseup', () => {
    let probeRenders = 0
    const { container } = render(
      <SidebarProvider defaultOpen>
        <Sidebar side="left">
          <SidebarRail />
        </Sidebar>
        <SidebarStateProbe
          onRender={() => {
            probeRenders += 1
          }}
        />
      </SidebarProvider>
    )

    const rail = container.querySelector<HTMLButtonElement>('[data-sidebar="rail"]')!
    expect(getSidebarWrapperWidth(container)).toBe('256px')

    fireEvent.mouseDown(rail, { clientX: 256 })
    const rendersAfterMouseDown = probeRenders

    // 60 live mousemove frames: --sidebar-width tracks every pixel with 0 React re-renders
    for (let i = 1; i <= 60; i += 1) {
      fireEvent.mouseMove(document, { clientX: 256 + i })
      expect(getSidebarWrapperWidth(container)).toBe(`${256 + i}px`)
    }
    expect(probeRenders).toBe(rendersAfterMouseDown)
    expect(localStorage.getItem('sidebar_width')).toBeNull()

    fireEvent.mouseUp(document)
    expect(localStorage.getItem('sidebar_width')).toBe('316')

    // Double-click resets width and persists without re-rendering consumers
    const rendersBeforeReset = probeRenders
    fireEvent.doubleClick(rail)
    expect(getSidebarWrapperWidth(container)).toBe('256px')
    expect(localStorage.getItem('sidebar_width')).toBe('256')
    expect(probeRenders).toBe(rendersBeforeReset)

    // Keyboard resize steps width, clamps to max, and resets on Home with 0 re-renders
    fireEvent.keyDown(rail, { key: 'ArrowRight' })
    expect(getSidebarWrapperWidth(container)).toBe('272px')
    expect(localStorage.getItem('sidebar_width')).toBe('272')
    fireEvent.keyDown(rail, { key: 'Home' })
    expect(getSidebarWrapperWidth(container)).toBe('256px')
    expect(localStorage.getItem('sidebar_width')).toBe('256')
    expect(probeRenders).toBe(rendersBeforeReset)
  })

  it('cleans up drag listeners, body styles, and persists width on window blur or unmount', () => {
    const { container, unmount } = render(
      <SidebarProvider defaultOpen>
        <Sidebar side="left">
          <SidebarRail />
        </Sidebar>
      </SidebarProvider>
    )

    const rail = container.querySelector<HTMLButtonElement>('[data-sidebar="rail"]')!
    fireEvent.mouseDown(rail, { clientX: 256 })
    fireEvent.mouseMove(document, { clientX: 300 })
    expect(document.body.style.cursor).toBe('col-resize')

    fireEvent.blur(window)
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
    expect(localStorage.getItem('sidebar_width')).toBe('300')

    // Unmount mid-drag also cleans up and persists
    fireEvent.mouseDown(rail, { clientX: 300 })
    fireEvent.mouseMove(document, { clientX: 340 })
    unmount()
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
    expect(localStorage.getItem('sidebar_width')).toBe('340')
  })

  it('renders the exported desktop sidebar building blocks', () => {
    const { container } = render(
      <SidebarProvider defaultOpen={false}>
        <Sidebar side="right" variant="floating" collapsible="icon">
          <SidebarHeader>
            <SidebarInput aria-label="Search" />
          </SidebarHeader>
          <SidebarSeparator />
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel asChild>
                <span>Group</span>
              </SidebarGroupLabel>
              <SidebarGroupAction asChild aria-label="Add">
                <button type="button">+</button>
              </SidebarGroupAction>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton tooltip="Open notes" isActive size="lg" variant="outline">
                      <span>Notes</span>
                    </SidebarMenuButton>
                    <SidebarMenuAction showOnHover aria-label="More" />
                    <SidebarMenuBadge>2</SidebarMenuBadge>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuSkeleton showIcon />
                  </SidebarMenuItem>
                  <SidebarMenuSub>
                    <SidebarMenuSubItem>
                      <SidebarMenuSubButton href="#sub" size="sm" isActive>
                        Sub
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  </SidebarMenuSub>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter>Footer</SidebarFooter>
          <SidebarRail />
        </Sidebar>
        <SidebarInset>Inset</SidebarInset>
        <SidebarTrigger aria-label="Toggle" />
      </SidebarProvider>
    )

    expect(container.querySelector('[data-slot="sidebar-input"]')).not.toBeNull()
    expect(container.querySelector('[data-slot="sidebar-separator"]')).not.toBeNull()
    expect(container.querySelector('[data-slot="sidebar-menu-badge"]')).toHaveTextContent('2')
    expect(container.querySelector('[data-slot="sidebar-menu-skeleton"]')).not.toBeNull()
    expect(container.querySelector('[data-slot="sidebar-menu-sub-button"]')).toHaveTextContent(
      'Sub'
    )
    expect(container.querySelector('[data-slot="sidebar-inset"]')).toHaveTextContent('Inset')

    fireEvent.click(screen.getByLabelText('Toggle'))
    expect(container.querySelector('[data-slot="sidebar"]')).toHaveAttribute(
      'data-state',
      'expanded'
    )
  })

  it('throws when useSidebar is read outside a provider', () => {
    expect(() => render(<SidebarStateProbe />)).toThrow(
      'useSidebar must be used within a SidebarProvider.'
    )
  })
})

describe('SidebarProvider open-state persistence', () => {
  beforeEach(() => {
    localStorage.clear()
    setWindowWidth(1024)
    mocks.logger.error.mockClear()
    dispatcher = renderHook(() => useCommandDispatcher())
  })

  afterEach(() => {
    dispatcher.unmount()
    vi.restoreAllMocks()
  })

  it('restores a collapsed sidebar from localStorage on mount', () => {
    localStorage.setItem('sidebar_open', 'false')

    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')
  })

  it('falls back to defaultOpen when the key was never written', () => {
    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('expanded')
    expect(localStorage.getItem('sidebar_open')).toBeNull()
  })

  it('writes the open state to localStorage on toggle', () => {
    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')
    expect(localStorage.getItem('sidebar_open')).toBe('false')

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    expect(localStorage.getItem('sidebar_open')).toBe('true')
  })

  it('stays collapsed across a remount, which is what a vault switch does', () => {
    // App.tsx keys SidebarProvider by vaultPath, so switching vaults remounts it.
    const first = render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })
    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')

    first.unmount()

    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')
  })

  it('logs and falls back to defaultOpen when the read throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key: string) => {
      if (key === 'sidebar_open') throw new Error('storage blocked')
      return null
    })

    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('expanded')
    expect(mocks.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('sidebar open state'),
      expect.any(Error)
    )
  })

  it('shares one open state and width across providers, so a kept vault workspace comes back current', () => {
    // Two vault workspaces: the second is kept mounted but hidden.
    const view = (hideSecond: boolean) => (
      <>
        <SidebarProvider defaultOpen>
          <Sidebar side="left">
            <SidebarRail />
          </Sidebar>
          <SidebarStateProbe />
        </SidebarProvider>
        <Activity mode={hideSecond ? 'hidden' : 'visible'}>
          <SidebarProvider defaultOpen>
            <SidebarStateProbe />
          </SidebarProvider>
        </Activity>
      </>
    )
    const { container, rerender } = render(view(true))

    const rail = container.querySelector<HTMLButtonElement>('[data-sidebar="rail"]')!
    fireEvent.mouseDown(rail, { clientX: 256 })
    fireEvent.mouseMove(document, { clientX: 320 })
    fireEvent.mouseUp(document)

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })
    rerender(view(false))

    const states = screen.getAllByTestId('sidebar-state').map((el) => el.textContent)
    expect(states).toEqual(['collapsed', 'collapsed'])

    const widths = Array.from(
      container.querySelectorAll<HTMLElement>('[data-slot="sidebar-wrapper"]')
    ).map((el) => el.style.getPropertyValue('--sidebar-width'))
    expect(widths).toEqual(['320px', '320px'])
  })

  it('logs and keeps toggling when the write throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string) => {
      if (key === 'sidebar_open') throw new Error('storage blocked')
    })

    render(
      <SidebarProvider defaultOpen>
        <SidebarStateProbe />
      </SidebarProvider>
    )

    fireEvent.keyDown(window, { key: 'b', ...sidebarToggleShortcutInit() })

    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('collapsed')
    expect(mocks.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('sidebar open state'),
      expect.any(Error)
    )
  })
})
