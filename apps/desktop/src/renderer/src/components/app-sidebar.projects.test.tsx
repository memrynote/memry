import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { forwardRef, useEffect, useImperativeHandle, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

import { DndContext } from '@dnd-kit/core'

import { AppSidebar } from './app-sidebar'

const mocks = vi.hoisted(() => ({
  openSidebarItem: vi.fn(),
  isActiveItem: vi.fn(() => false),
  updateProject: vi.fn(),
  updateTabTitleByEntityId: vi.fn(),
  projects: [{ id: 'p1', name: 'Launch', color: '#f00', isArchived: false }] as Array<{
    id: string
    name: string
    color: string
    isArchived: boolean
  }>
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))

vi.mock('@/components/onboarding/use-first-run-tour', () => ({
  useFirstRunTour: () => {}
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() }
}))

vi.mock('@/components/vault-switcher', () => ({
  VaultSwitcher: () => <div>Vault switcher</div>
}))

vi.mock('@/components/ui/sidebar', () => ({
  Sidebar: ({ children }: { children: ReactNode }) => <aside>{children}</aside>,
  SidebarContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarFooter: ({ children }: { children: ReactNode }) => <footer>{children}</footer>,
  SidebarHeader: ({ children }: { children?: ReactNode }) => <header>{children}</header>,
  SidebarRail: () => <div data-testid="sidebar-rail" />,
  useSidebar: () => ({ state: 'expanded' })
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>
}))

vi.mock('@/components/sidebar/app-rail', () => ({
  AppRail: () => <nav>Sidebar nav</nav>
}))

vi.mock('@/components/sidebar-section', () => ({
  expandSidebarSection: vi.fn(),
  SidebarSection: ({
    label,
    actions,
    actionsAlwaysVisible,
    children
  }: {
    label: string
    actions?: ReactNode
    actionsAlwaysVisible?: boolean
    children: ReactNode
  }) => (
    // `actionsAlwaysVisible` surfaces as an attribute because the real reveal is
    // a Tailwind class the sidebar never sees; whether it is on screen is the
    // section's own test (sidebar-section.focus-reveal.test.tsx). What belongs
    // here is only that the sidebar asks for it in the empty case.
    <section aria-label={label} data-actions-pinned={actionsAlwaysVisible ? 'true' : 'false'}>
      <h2>{label}</h2>
      {actions}
      {children}
    </section>
  )
}))

vi.mock('@/components/tasks/project-modal', () => ({
  ProjectModal: ({ isOpen, project }: { isOpen: boolean; project?: { id: string } | null }) =>
    isOpen ? (
      <div data-testid="project-modal">{project ? `edit:${project.id}` : 'create'}</div>
    ) : null
}))

vi.mock('@/components/notes-tree', () => ({
  NotesTree: forwardRef(
    ({ onTargetFolderChange }: { onTargetFolderChange: (folder: string) => void }, ref) => {
      useImperativeHandle(ref, () => ({
        expandAll: vi.fn(),
        collapseAll: vi.fn(),
        createNote: vi.fn(),
        createFolder: vi.fn()
      }))
      useEffect(() => {
        onTargetFolderChange('')
      }, [onTargetFolderChange])
      return <div>Notes tree</div>
    }
  )
}))

vi.mock('@/components/sidebar/sidebar-tag-list', () => ({
  SidebarTagList: () => <div>Tag list</div>
}))

// Heavy child, and the only one that subscribes to canvas IPC events. The
// spatialCanvas flag defaults on, so this tree now mounts in every sidebar
// test; its own behavior is covered by canvas-tree.test.tsx.
vi.mock('@/components/sidebar/canvas-tree/canvas-tree', () => ({
  CanvasTree: () => <div>Canvas tree</div>
}))

vi.mock('@/components/sidebar/sidebar-bookmark-list', () => ({
  SidebarBookmarkList: () => <div>Bookmark list</div>
}))

vi.mock('@/components/sidebar/sidebar-drill-down-container', () => ({
  SidebarDrillDownContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

vi.mock('@/components/sidebar/sidebar-update-row', () => ({
  SidebarUpdateRow: () => null
}))

vi.mock('@/components/sidebar/sidebar-feedback-button', () => ({
  SidebarFeedbackButton: () => null
}))

vi.mock('@/contexts/selected-folder-context', () => ({
  useSelectedFolder: () => ({ setSelectedFolder: vi.fn() })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { createInSelectedFolder: false } })
}))

vi.mock('@/hooks/use-sidebar-navigation', () => ({
  useSidebarNavigation: () => ({
    openSidebarItem: mocks.openSidebarItem
  })
}))

vi.mock('@/hooks/use-is-item-active', () => ({
  useIsItemActive: () => mocks.isActiveItem
}))

vi.mock('@/contexts/tabs', () => ({
  useTabActions: () => ({
    openTab: vi.fn(),
    updateTabTitleByEntityId: mocks.updateTabTitleByEntityId
  })
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ open: vi.fn() })
}))

vi.mock('@/services/notes-service', () => ({
  onNoteCreated: () => vi.fn(),
  notesService: { create: vi.fn(), importFiles: vi.fn() }
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: { status: 'unauthenticated' } })
}))

vi.mock('@/components/sync/sync-status', () => ({
  SyncStatus: () => <button type="button">Sync status</button>
}))

vi.mock('@/hooks/use-inbox', () => ({
  useInboxBadgeCount: () => 0
}))

vi.mock('@/hooks/use-file-drop', () => ({
  FILE_DROP_FOLDER_ATTR: 'data-file-drop-folder',
  useFileDrop: () => ({ isDraggingFiles: false, dropFolder: null, dropHandlers: {} })
}))

vi.mock('@/components/ui/picker', () => ({
  Picker: Object.assign(({ children }: { children: ReactNode }) => <>{children}</>, {
    Trigger: ({ children }: { children: ReactNode }) => <>{children}</>,
    Content: () => null
  })
}))

// Projects data source: the sidebar reads active projects from the same
// TasksProvider context used elsewhere (@/contexts/tasks), via the nullable
// accessor so the sidebar still renders when no TasksProvider is mounted.
vi.mock('@/contexts/tasks', () => ({
  useTasksOptional: () => ({
    projects: mocks.projects,
    updateProject: mocks.updateProject
  }),
  useTaskProjectsOptional: () => ({
    projects: mocks.projects,
    updateProject: mocks.updateProject
  })
}))

// Heavy child (drag-and-drop, edit/archive/delete affordances) — this test only
// verifies the sidebar wires projects + click-through, not the list's own
// rendering, which is covered by its sibling component tests.
vi.mock('@/components/sidebar/sortable-project-list', () => ({
  SortableProjectList: ({
    projects,
    onProjectClick,
    onProjectRename
  }: {
    projects: Array<{ id: string; name: string }>
    onProjectClick: (projectId: string) => void
    onProjectRename?: (projectId: string, name: string) => Promise<void> | void
  }) => (
    <div>
      {projects.map((project) => (
        <div key={project.id}>
          <button type="button" onClick={() => onProjectClick(project.id)}>
            {project.name}
          </button>
          {onProjectRename && (
            <button
              type="button"
              onClick={() => void onProjectRename(project.id, `${project.name} v2`)}
            >
              {`rename:${project.id}`}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}))

const DEFAULT_PROJECTS = [{ id: 'p1', name: 'Launch', color: '#f00', isArchived: false }]

// AppSidebar's sections are sortable, and dnd-kit's monitor requires an enclosing
// DndContext — the app mounts one in App.tsx (DragProvider) around everything.
const DndWrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
  <DndContext>{children}</DndContext>
)

describe('AppSidebar projects section', () => {
  beforeEach(() => {
    mocks.projects = DEFAULT_PROJECTS.map((project) => ({ ...project }))
    mocks.openSidebarItem.mockClear()
    mocks.updateProject.mockReset().mockResolvedValue(undefined)
    mocks.updateTabTitleByEntityId.mockClear()
    vi.mocked(toast.error).mockClear()
  })

  // The section header "+" is the only project entry point that does not go
  // through the Tasks page: the empty-state CTA disappears after the first
  // project, and nothing else in the sidebar creates one.
  it('opens the project modal in create mode from the section header', () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    expect(screen.queryByTestId('project-modal')).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('newProject'))

    expect(screen.getByTestId('project-modal')).toHaveTextContent('create')
  })

  it('pins the header actions open while there are no projects', () => {
    mocks.projects = []
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    expect(screen.getByRole('region', { name: 'projects' })).toHaveAttribute(
      'data-actions-pinned',
      'true'
    )
  })

  it('lets the header actions fall back to hover once a project exists', () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    expect(screen.getByRole('region', { name: 'projects' })).toHaveAttribute(
      'data-actions-pinned',
      'false'
    )
  })

  it('renders active projects and opens Project Home on click', () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    expect(screen.getByText('Launch')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Launch'))

    expect(mocks.openSidebarItem).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'project',
        entityId: 'p1'
      })
    )
  })

  it('wires inline project rename to updateProject and updates open tab title', async () => {
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    fireEvent.click(screen.getByRole('button', { name: 'rename:p1' }))

    await waitFor(() =>
      expect(mocks.updateProject).toHaveBeenCalledWith('p1', { name: 'Launch v2' })
    )
    expect(mocks.updateTabTitleByEntityId).toHaveBeenCalledWith('p1', 'Launch v2')
  })

  it('toasts when project rename fails', async () => {
    mocks.updateProject.mockRejectedValueOnce(new Error('disk full'))
    render(<AppSidebar currentPage="inbox" viewCounts={{}} />, { wrapper: DndWrapper })

    fireEvent.click(screen.getByRole('button', { name: 'rename:p1' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('disk full'))
    expect(mocks.updateTabTitleByEntityId).not.toHaveBeenCalled()
  })
})
