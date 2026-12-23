import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { notesService } from '@/services/notes-service'
import type { ProjectHubData } from './use-project-hub'
import type * as UseProjectHubModule from './use-project-hub'
import type { HubHandlers } from './tabs/hub-handlers'
import { ProjectPage } from './index'

const hubMock = vi.fn()

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/services/notes-service', () => ({ notesService: { update: vi.fn() } }))
vi.mock('./use-project-hub', async (importOriginal) => ({
  ...(await importOriginal<typeof UseProjectHubModule>()),
  useProjectHub: () => hubMock()
}))
vi.mock('@/contexts/tasks', () => ({
  useTasksContext: () => ({
    tasks: [],
    projects: [],
    addTask: vi.fn(),
    updateTask: vi.fn(),
    deleteTask: vi.fn(),
    updateProject: vi.fn()
  })
}))
vi.mock('@/contexts/tabs', () => ({ useTabActions: () => ({ openTab: vi.fn() }) }))
vi.mock('@/hooks', () => ({
  useUndoTracker: () => ({ registerUndo: vi.fn(), removeUndoEntry: vi.fn() })
}))
vi.mock('@/hooks/use-tab-view-state', () => ({
  useTabViewState: ({ defaultValue }: { defaultValue: unknown }) => [defaultValue, vi.fn()]
}))
vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))
vi.mock('./use-project-commands', () => ({ useProjectCommands: vi.fn() }))

// The page chrome and the other tabs have their own suites. The All tab, the page's default
// tab, is stubbed to expose the icon handler this suite drives.
vi.mock('./project-capture-input', () => ({ ProjectCaptureInput: () => null }))
vi.mock('./project-tab-bar', () => ({ ProjectTabBar: () => null }))
vi.mock('@/components/tasks/project-modal', () => ({ ProjectModal: () => null }))
vi.mock('@/components/tasks/task-list', () => ({ TaskList: () => null }))
vi.mock('@/components/tab-scroll-pane', () => ({
  TabScrollPane: ({ children }: { children: React.ReactNode }) => children
}))
vi.mock('./project-rail', () => ({ ProjectRail: () => null }))
vi.mock('./tabs/list-tab', () => ({ ListTab: () => null }))
vi.mock('./tabs/overview-tab', () => ({ OverviewTab: () => null }))
vi.mock('./tabs/all-tab', () => ({
  AllTab: ({ handlers }: { handlers: HubHandlers }) => (
    <button type="button" onClick={() => handlers.onNoteIconChange('n1', '🌱')}>
      set icon
    </button>
  )
}))

const update = vi.mocked(notesService.update)
const toastError = vi.mocked(toast.error)

const project = {
  id: 'p1',
  name: 'Redesign',
  icon: null,
  color: '#ff671a',
  isArchived: false,
  statuses: [{ id: 's1', name: 'Todo', color: '#888', type: 'todo', order: 0 }]
}

function renderPage(): ReturnType<typeof vi.fn> {
  const refresh = vi.fn()
  const hub: Partial<ProjectHubData> = {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the page reads only the fields set here
    project: project as unknown as ProjectHubData['project'],
    tasks: [],
    rowTasks: [],
    notes: [],
    pinnedNotes: [],
    files: [],
    events: [],
    counts: { tasks: 0, notes: 0, files: 0, events: 0 },
    homeNoteId: null,
    refresh
  }
  hubMock.mockReturnValue(hub)
  render(<ProjectPage projectId="p1" />)
  return refresh
}

beforeEach(() => {
  update.mockReset()
  toastError.mockReset()
})

describe('ProjectPage note icon change', () => {
  it('toasts a refused write and does not refresh the hub', async () => {
    update.mockResolvedValue({ success: false, note: null, error: 'Vault is read-only' })
    const refresh = renderPage()

    await userEvent.click(screen.getByRole('button', { name: 'set icon' }))

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Vault is read-only'))
    expect(update).toHaveBeenCalledWith({ id: 'n1', emoji: '🌱' })
    expect(refresh).not.toHaveBeenCalled()
  })

  it('toasts a rejected update with the icon fallback and does not refresh the hub', async () => {
    update.mockRejectedValue(new Error(''))
    const refresh = renderPage()

    await userEvent.click(screen.getByRole('button', { name: 'set icon' }))

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Failed to update icon'))
    expect(refresh).not.toHaveBeenCalled()
  })

  it('refreshes the hub after a saved icon, with no toast', async () => {
    update.mockResolvedValue({ success: true, note: null })
    const refresh = renderPage()

    await userEvent.click(screen.getByRole('button', { name: 'set icon' }))

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(toastError).not.toHaveBeenCalled()
  })
})
