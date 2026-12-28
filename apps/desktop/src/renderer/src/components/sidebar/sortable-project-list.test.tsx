import { DndContext, type DragEndEvent } from '@dnd-kit/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarProvider } from '@/components/ui/sidebar'
import type { Project } from '@/data/tasks-data'
import { PROJECT_SORT_DRAG_TYPE } from './sidebar-drag-types'
import { PROJECT_VIRTUALIZE_THRESHOLD, SortableProjectList } from './sortable-project-list'

const mocks = vi.hoisted(() => ({
  openInNewTab: vi.fn(),
  openToTheSide: vi.fn()
}))

vi.mock('@/hooks/use-open-target', () => ({
  useOpenTarget: () => ({
    openInNewTab: mocks.openInNewTab,
    openToTheSide: mocks.openToTheSide
  }),
  useOpenPage: () => ({ openPage: vi.fn(), reuseActiveTab: false })
}))

function makeProjects(count: number): Project[] {
  return Array.from({ length: count }, (_, index) => {
    const padded = String(index).padStart(3, '0')
    return {
      id: `proj-${padded}`,
      name: `Project ${padded}`,
      description: '',
      icon: 'folder',
      color: '#3b82f6',
      statuses: [],
      isDefault: false,
      isArchived: false,
      createdAt: new Date(2026, 0, 1, 0, index),
      taskCount: index % 5
    }
  })
}

interface RenderListOptions {
  projects: Project[]
  activeProjectId?: string | null
  reorderDisabled?: boolean
  sidebarDefaultOpen?: boolean
  onProjectClick?: (projectId: string) => void
  onProjectEdit?: (project: Project) => void
  onProjectRename?: (projectId: string, name: string) => Promise<void> | void
  onDragEnd?: (event: DragEndEvent) => void
}

function renderList({
  projects,
  activeProjectId = null,
  reorderDisabled = false,
  sidebarDefaultOpen = true,
  onProjectClick = vi.fn(),
  onProjectEdit = vi.fn(),
  onProjectRename = vi.fn(),
  onDragEnd
}: RenderListOptions) {
  const buildTree = (next: Partial<RenderListOptions> = {}) => {
    const opts = {
      projects,
      activeProjectId,
      reorderDisabled,
      sidebarDefaultOpen,
      onProjectClick,
      onProjectEdit,
      onProjectRename,
      onDragEnd,
      ...next
    }
    return (
      <SidebarProvider defaultOpen={opts.sidebarDefaultOpen}>
        <DndContext onDragEnd={opts.onDragEnd}>
          <ul>
            <SortableProjectList
              projects={opts.projects}
              activeProjectId={opts.activeProjectId}
              onProjectClick={opts.onProjectClick}
              onProjectEdit={opts.onProjectEdit}
              onProjectRename={opts.onProjectRename}
              onProjectArchive={vi.fn()}
              onProjectDelete={vi.fn()}
              onProjectsReorder={vi.fn()}
              onCreateProject={vi.fn()}
              reorderDisabled={opts.reorderDisabled}
            />
          </ul>
        </DndContext>
      </SidebarProvider>
    )
  }

  const utils = render(buildTree())
  return {
    ...utils,
    rerenderList: (next: Partial<RenderListOptions>) => utils.rerender(buildTree(next))
  }
}

beforeEach(() => {
  localStorage.clear()
  mocks.openInNewTab.mockReset()
  mocks.openToTheSide.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.style.pointerEvents = ''
})

describe('SortableProjectList virtualization, hoisted menu, DnD pinning, and tooltips', () => {
  it('switches from flat auto-height to virtualized at the exact threshold boundary (40 flat vs 41 virtualized)', () => {
    const onProjectClick = vi.fn()
    const { rerenderList } = renderList({
      projects: makeProjects(PROJECT_VIRTUALIZE_THRESHOLD),
      onProjectClick
    })

    expect(screen.queryByTestId('project-list-virtual-scroll')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^Project \d{3}$/)).toHaveLength(PROJECT_VIRTUALIZE_THRESHOLD)

    const flatRow = screen.getByText('Project 000').closest('[data-sidebar="menu-item"]')
    expect(flatRow?.parentElement?.className ?? '').not.toContain('overflow-y-auto')
    expect(flatRow?.parentElement?.className ?? '').not.toContain('max-h-[40vh]')
    expect(flatRow?.parentElement?.className ?? '').not.toContain('scrollbar-gutter')

    fireEvent.click(screen.getByText('Project 002'))
    expect(onProjectClick).toHaveBeenCalledWith('proj-002')

    fireEvent.mouseDown(screen.getByText('Project 003'), { button: 1 })
    expect(mocks.openInNewTab).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'proj-003', title: 'Project 003' }),
      { background: true }
    )

    rerenderList({ projects: makeProjects(PROJECT_VIRTUALIZE_THRESHOLD + 1) })

    const virtualScroll = screen.getByTestId('project-list-virtual-scroll')
    expect(virtualScroll.className).toContain('max-h-[40vh]')
    expect(virtualScroll.className).toContain('overflow-y-auto')
    expect(virtualScroll.className).toContain('[scrollbar-gutter:stable]')

    const mountedRows = virtualScroll.querySelectorAll('[data-sidebar="menu-item"]')
    expect(mountedRows.length).toBeGreaterThan(0)
    expect(mountedRows.length).toBeLessThan(PROJECT_VIRTUALIZE_THRESHOLD)

    // Strictly one ARIA listitem per mounted row (useSortable sets role="button" on the inner <li>,
    // so there are no nested listitem roles).
    const listItems = within(virtualScroll).getAllByRole('listitem')
    expect(listItems).toHaveLength(mountedRows.length)
    expect(within(listItems[0]).queryAllByRole('listitem')).toHaveLength(0)

    const wrapper0 = virtualScroll.querySelector<HTMLElement>('[data-index="0"]')
    const wrapper1 = virtualScroll.querySelector<HTMLElement>('[data-index="1"]')
    expect(wrapper0).toHaveAttribute('role', 'listitem')
    expect(wrapper0).toHaveAttribute('aria-setsize', String(PROJECT_VIRTUALIZE_THRESHOLD + 1))
    expect(wrapper0).toHaveAttribute('aria-posinset', '1')
    expect(wrapper1).toHaveAttribute('aria-posinset', '2')
    expect(wrapper0?.className).toContain('start-0')
    expect(wrapper0?.className).toContain('end-0')
    expect(wrapper0?.className).not.toContain('left-0')
    expect(wrapper0?.className).not.toContain('right-0')
  })

  it.each([
    { label: '12px root font', rowHeight: 22 },
    { label: '24px root font', rowHeight: 43 }
  ])('measures dynamic virtualized row heights so $label never overlaps', ({ rowHeight }) => {
    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.index !== undefined ? rowHeight : 0
      }
    })

    try {
      renderList({ projects: makeProjects(80) })
      const virtualScroll = screen.getByTestId('project-list-virtual-scroll')
      const row0 = virtualScroll.querySelector<HTMLElement>('[data-index="0"]')
      const row1 = virtualScroll.querySelector<HTMLElement>('[data-index="1"]')
      const row2 = virtualScroll.querySelector<HTMLElement>('[data-index="2"]')

      expect(row0?.style.transform).toBe('translateY(0px)')
      expect(row1?.style.transform).toBe(`translateY(${rowHeight}px)`)
      expect(row2?.style.transform).toBe(`translateY(${rowHeight * 2}px)`)
    } finally {
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
    }
  })

  it('pins the actively dragged virtualized project across scroll and clears pin on Escape cancel', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const onDragEnd = vi.fn()
    renderList({ projects: makeProjects(120), onDragEnd })

    const virtualScroll = screen.getByTestId('project-list-virtual-scroll')
    const mountedTargets = virtualScroll.querySelectorAll<HTMLElement>('[data-sidebar="menu-item"]')
    mountedTargets.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, index * 29, 200, 29))
    })

    // Start keyboard drag on row 0: wrapper gets pinned & raised with z-10.
    fireEvent.keyDown(mountedTargets[0], { code: 'Space' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(virtualScroll.querySelector<HTMLElement>('[data-index="0"]')?.className).toContain(
      'z-10'
    )

    // Scrolling far down keeps the dragged row mounted in DndContext.
    Object.defineProperty(virtualScroll, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 2500
    })
    fireEvent.scroll(virtualScroll)
    expect(screen.getByText('Project 000')).toBeInTheDocument()
    expect(virtualScroll.querySelector('[data-index="0"]')).not.toBeNull()

    // Cancelling with Escape releases the pin without emitting onDragEnd.
    fireEvent.keyDown(mountedTargets[0], { code: 'Escape' })
    expect(onDragEnd).not.toHaveBeenCalled()

    // Scroll back to top and complete a keyboard reorder drop.
    Object.defineProperty(virtualScroll, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0
    })
    fireEvent.scroll(virtualScroll)

    const refreshedTargets = virtualScroll.querySelectorAll<HTMLElement>(
      '[data-sidebar="menu-item"]'
    )
    refreshedTargets.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, index * 29, 200, 29))
    })

    fireEvent.keyDown(refreshedTargets[0], { code: 'Space' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    fireEvent.keyDown(refreshedTargets[0], { code: 'ArrowDown' })
    fireEvent.keyDown(refreshedTargets[0], { code: 'Space' })

    expect(onDragEnd).toHaveBeenCalledTimes(1)
    expect(onDragEnd.mock.calls[0][0].active.id).toBe('proj-000')
    expect(onDragEnd.mock.calls[0][0].active.data.current?.type).toBe(PROJECT_SORT_DRAG_TYPE)
    expect(onDragEnd.mock.calls[0][0].over?.id).toBe('proj-001')
  })

  it('hoists one ContextMenu supporting right-click, Ctrl+Click, Shift+F10, ContextMenu key, and inline rename', async () => {
    const onProjectEdit = vi.fn()
    const onProjectRename = vi.fn()
    const projects = makeProjects(100)
    renderList({ projects, onProjectEdit, onProjectRename })

    // Closed list mounts zero context menu items.
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()

    // Right-click on empty scroll whitespace does not open a stale menu.
    const virtualScroll = screen.getByTestId('project-list-virtual-scroll')
    const emptyClick = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    virtualScroll.dispatchEvent(emptyClick)
    expect(emptyClick.defaultPrevented).toBe(true)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    // Right-click on Project 000 opens menu and executes Settings.
    const btn0 = screen.getByRole('button', { name: 'Project 000' })
    fireEvent.contextMenu(btn0)
    let menu = await screen.findByRole('menu')
    // F2 while context menu is open must not trigger inline rename.
    fireEvent.keyDown(btn0, { key: 'F2' })
    expect(screen.queryByRole('textbox', { name: 'Rename' })).not.toBeInTheDocument()

    fireEvent.click(within(menu).getByRole('menuitem', { name: /settings/i }))
    expect(onProjectEdit).toHaveBeenCalledWith(projects[0])
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    // macOS Ctrl+Click (button === 0, ctrlKey === true) opens menu for Project 001.
    const btn1 = screen.getByRole('button', { name: 'Project 001' })
    fireEvent.contextMenu(btn1, { button: 0, ctrlKey: true })
    menu = await screen.findByRole('menu')
    fireEvent.click(within(menu).getByRole('menuitem', { name: /open to the side/i }))
    expect(mocks.openToTheSide).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'proj-001', title: 'Project 001' })
    )
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    // Shift+F10 opens menu on the focused row.
    const btn2 = screen.getByRole('button', { name: 'Project 002' })
    btn2.focus()
    fireEvent.keyDown(btn2, { key: 'F10', shiftKey: true })
    menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument()
    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    // ContextMenu key opens menu and starts inline rename; right-click inside input preserves native menu.
    btn2.focus()
    fireEvent.keyDown(btn2, { key: 'ContextMenu' })
    menu = await screen.findByRole('menu')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }))

    const input = await screen.findByRole('textbox', { name: 'Rename' })
    expect(input).toHaveValue('Project 002')
    const inputContextEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    input.dispatchEvent(inputContextEvent)
    expect(inputContextEvent.defaultPrevented).toBe(false)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'Renamed Project 002' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(onProjectRename).toHaveBeenCalledWith('proj-002', 'Renamed Project 002')
    )
  })

  it('pins context-menu target during scroll and releases body pointer-events if target is deleted while open', async () => {
    const projects = makeProjects(100)
    const { rerenderList } = renderList({ projects })

    const virtualScroll = screen.getByTestId('project-list-virtual-scroll')
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Project 000' }))
    await screen.findByRole('menu')

    // Scrolling far down keeps row 0 pinned while its menu is open.
    Object.defineProperty(virtualScroll, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 2500
    })
    fireEvent.scroll(virtualScroll)
    expect(screen.getByText('Project 000')).toBeInTheDocument()

    // Deleting Project 000 while its context menu is open unmounts ContextMenuContent
    // cleanly without leaving body pointer-events locked.
    rerenderList({ projects: projects.slice(1) })
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    expect(document.body.style.pointerEvents).not.toBe('none')

    // Subsequent right-click on Project 001 opens normally.
    Object.defineProperty(virtualScroll, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0
    })
    fireEvent.scroll(virtualScroll)
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Project 001' }))
    const reopened = await screen.findByRole('menu')
    expect(within(reopened).getByRole('menuitem', { name: /settings/i })).toBeInTheDocument()
  })

  it('skips Radix Tooltip when sidebar is expanded and preserves tooltip when sidebar is collapsed', async () => {
    const projects = makeProjects(5)
    const { container, rerenderList } = renderList({ projects, sidebarDefaultOpen: true })

    // Expanded sidebar mounts zero Radix TooltipTrigger wrappers on project rows.
    expect(container.querySelectorAll('[data-slot="tooltip-trigger"]')).toHaveLength(0)

    // Collapsed sidebar mounts Radix TooltipTrigger and reveals the project name tooltip on focus.
    rerenderList({ projects, sidebarDefaultOpen: false })
    const btn0 = screen.getByRole('button', { name: 'Project 000' })
    expect(btn0).toHaveAttribute('data-slot', 'sidebar-menu-button')
    expect(btn0).toHaveAttribute('data-state', 'closed')

    fireEvent.focus(btn0)
    await waitFor(() => {
      const tooltip = screen.getByRole('tooltip')
      expect(tooltip).toHaveTextContent('Project 000')
    })
  })
})
