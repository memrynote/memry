import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { ReactElement } from 'react'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ProjectSelector, computeProjectTaskCounts } from './project-selector'
import { useTasksOptional } from '@/contexts/tasks'
import type { Project } from '@/data/tasks-data'
import type { Task } from '@/data/task-model'

vi.mock('@/contexts/tasks', () => ({
  useTasksOptional: vi.fn(),
  useTasksContext: vi.fn()
}))

const statuses = [
  { id: 'todo', name: 'Todo', color: '#000', type: 'todo' as const, order: 0 },
  { id: 'done', name: 'Done', color: '#000', type: 'done' as const, order: 1 }
]

const projects: Project[] = [
  {
    id: 'work',
    name: 'Work',
    description: '',
    icon: 'briefcase',
    color: '#EF4444',
    statuses,
    isDefault: false,
    isArchived: false,
    createdAt: new Date(),
    taskCount: 1
  },
  {
    id: 'home',
    name: 'Home',
    description: '',
    icon: 'home',
    color: '#10B981',
    statuses,
    isDefault: false,
    isArchived: false,
    createdAt: new Date(),
    taskCount: 0
  },
  {
    id: 'old',
    name: 'Old',
    description: '',
    icon: 'archive',
    color: '#999999',
    statuses: [],
    isDefault: false,
    isArchived: true,
    createdAt: new Date(),
    taskCount: 0
  }
]

const tasks = [
  { id: 't1', projectId: 'work', statusId: 'todo', parentId: null }
] as unknown as Task[]

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

function renderWithI18n(ui: ReactElement) {
  return render(
    <TooltipProvider>
      <I18nextProvider i18n={i18nEn}>{ui}</I18nextProvider>
    </TooltipProvider>
  )
}

describe('ProjectSelector', () => {
  const onProjectSelect = vi.fn()
  const onProjectEdit = vi.fn()
  const onProjectArchive = vi.fn()
  const onProjectDelete = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useTasksOptional).mockReturnValue({ addProject: vi.fn() } as never)
  })

  const renderSelector = (selectedProjectId: string | null = 'work') =>
    renderWithI18n(
      <ProjectSelector
        tasks={tasks}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onProjectSelect={onProjectSelect}
        onProjectEdit={onProjectEdit}
        onProjectArchive={onProjectArchive}
        onProjectDelete={onProjectDelete}
      />
    )

  it('lists active projects with incomplete counts and a create footer; excludes archived', async () => {
    const user = userEvent.setup()
    renderSelector()

    await user.click(screen.getByRole('combobox'))

    expect(screen.getByRole('option', { name: /work/i })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /home/i })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /old/i })).not.toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create project' })).toBeInTheDocument()
  })

  it('calls onProjectSelect when a different project is chosen', async () => {
    const user = userEvent.setup()
    renderSelector('work')

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('option', { name: /home/i }))

    expect(onProjectSelect).toHaveBeenCalledWith('home')
  })

  it('edits the selected project via the trailing pencil button', async () => {
    const user = userEvent.setup()
    renderSelector('work')

    await user.click(screen.getByRole('button', { name: 'Edit project' }))

    expect(onProjectEdit).toHaveBeenCalledWith(projects[0])
  })

  it('runs per-row edit action from the actions menu', async () => {
    const user = userEvent.setup()
    renderSelector('home')

    await user.click(screen.getByRole('combobox'))
    const workOption = screen.getByRole('option', { name: /work/i })
    await user.click(within(workOption).getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'Edit project' }))

    expect(onProjectEdit).toHaveBeenCalledWith(projects[0])
  })

  it('runs archive and delete actions from the hoisted menu and closes the picker', async () => {
    const user = userEvent.setup()
    renderSelector('home')

    await user.click(screen.getByRole('combobox'))
    const workOption = screen.getByRole('option', { name: /work/i })
    await user.click(within(workOption).getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'Archive project' }))

    expect(onProjectArchive).toHaveBeenCalledWith(projects[0])
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())

    await user.click(screen.getByRole('combobox'))
    const workOptionAgain = screen.getByRole('option', { name: /work/i })
    await user.click(within(workOptionAgain).getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete project' }))

    expect(onProjectDelete).toHaveBeenCalledWith('work')
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
  })

  it('closes the hoisted actions menu cleanly and releases body pointer-events if the target project is deleted while open', async () => {
    const user = userEvent.setup()
    const { rerender } = renderSelector('home')

    await user.click(screen.getByRole('combobox'))
    const workOption = screen.getByRole('option', { name: /work/i })
    await user.click(within(workOption).getByRole('button', { name: 'More' }))
    expect(screen.getByRole('menuitem', { name: 'Edit project' })).toBeInTheDocument()

    // Remove the targeted project while the Radix modal DropdownMenu is open.
    rerender(
      <TooltipProvider>
        <I18nextProvider i18n={i18nEn}>
          <ProjectSelector
            tasks={tasks}
            projects={projects.filter((p) => p.id !== 'work')}
            selectedProjectId="home"
            onProjectSelect={onProjectSelect}
            onProjectEdit={onProjectEdit}
            onProjectArchive={onProjectArchive}
            onProjectDelete={onProjectDelete}
          />
        </I18nextProvider>
      </TooltipProvider>
    )

    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: 'Edit project' })).not.toBeInTheDocument()
    )
    expect(document.body.style.pointerEvents).not.toBe('none')

    // Picker remains interactive after the deleted-while-open cleanup.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
  })

  it('closes only the actions menu on Escape and keeps the picker open', async () => {
    const user = userEvent.setup()
    renderSelector('home')

    await user.click(screen.getByRole('combobox'))
    const workOption = screen.getByRole('option', { name: /work/i })
    const moreTrigger = within(workOption).getByRole('button', { name: 'More' })
    await user.click(moreTrigger)
    expect(screen.getByRole('menuitem', { name: 'Edit project' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: 'Edit project' })).not.toBeInTheDocument()
    )
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    expect(moreTrigger).toHaveFocus()
  })

  it('works with virtualized project lists (>= 30 projects) using one hoisted menu', async () => {
    const user = userEvent.setup()
    const manyProjects: Project[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `proj-${idx}`,
      name: `Project ${idx}`,
      description: '',
      icon: 'briefcase',
      color: '#EF4444',
      statuses,
      isDefault: false,
      isArchived: false,
      createdAt: new Date(),
      taskCount: 0
    }))
    const manyTasks = [
      { id: 't-0', projectId: 'proj-0', statusId: 'todo', parentId: null },
      { id: 't-1', projectId: 'proj-0', statusId: 'done', parentId: null }
    ] as unknown as Task[]

    renderWithI18n(
      <ProjectSelector
        tasks={manyTasks}
        projects={manyProjects}
        selectedProjectId="proj-1"
        onProjectSelect={onProjectSelect}
        onProjectEdit={onProjectEdit}
        onProjectArchive={onProjectArchive}
        onProjectDelete={onProjectDelete}
      />
    )

    await user.click(screen.getByRole('combobox'))
    expect(screen.getByTestId('project-picker-virtual')).toBeInTheDocument()

    const firstOption = screen.getByRole('option', { name: /Project 0/ })
    await user.click(within(firstOption).getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('menuitem', { name: 'Edit project' }))

    expect(onProjectEdit).toHaveBeenCalledWith(manyProjects[0])
  })

  it('opens the hoisted menu from More via Enter, Space, and ArrowDown in a virtualized list', async () => {
    const user = userEvent.setup()
    const manyProjects: Project[] = Array.from({ length: 40 }, (_, idx) => ({
      id: `proj-${idx}`,
      name: `Project ${idx}`,
      description: '',
      icon: 'briefcase',
      color: '#EF4444',
      statuses,
      isDefault: false,
      isArchived: false,
      createdAt: new Date(),
      taskCount: 0
    }))

    renderWithI18n(
      <ProjectSelector
        tasks={[]}
        projects={manyProjects}
        selectedProjectId="proj-1"
        onProjectSelect={onProjectSelect}
        onProjectEdit={onProjectEdit}
        onProjectArchive={onProjectArchive}
        onProjectDelete={onProjectDelete}
      />
    )

    await user.click(screen.getByRole('combobox'))
    expect(screen.getByTestId('project-picker-virtual')).toBeInTheDocument()

    const firstOption = screen.getByRole('option', { name: /Project 0/ })
    const moreTrigger = within(firstOption).getByRole('button', { name: 'More' })

    for (const key of ['{Enter}', ' ', '{ArrowDown}']) {
      moreTrigger.focus()
      await user.keyboard(key)
      const menu = await screen.findByRole('menu', { name: 'More' })
      expect(menu).toBeInTheDocument()
      await user.keyboard('{Escape}')
      await waitFor(() =>
        expect(screen.queryByRole('menu', { name: 'More' })).not.toBeInTheDocument()
      )
    }
  })
})

describe('computeProjectTaskCounts', () => {
  it('matches reference semantics across done, status-less, archived, subtask, and archived-project cases', () => {
    const sampleTasks = [
      // Counted: active project, top-level, non-archived, todo status
      { id: 't1', projectId: 'work', statusId: 'todo', parentId: null, archivedAt: null },
      // Counted: active project, unknown/missing statusId (status?.type !== 'done')
      { id: 't2', projectId: 'work', statusId: 'missing', parentId: null, archivedAt: null },
      { id: 't3', projectId: 'work', statusId: null, parentId: null, archivedAt: null },
      // Excluded: done status
      { id: 't4', projectId: 'work', statusId: 'done', parentId: null, archivedAt: null },
      // Excluded: subtask
      { id: 't5', projectId: 'work', statusId: 'todo', parentId: 't1', archivedAt: null },
      // Excluded: archived task
      { id: 't6', projectId: 'work', statusId: 'todo', parentId: null, archivedAt: '2026-01-01' },
      // Excluded: archived project (self-enforced even when unfiltered projects array is passed)
      { id: 't7', projectId: 'old', statusId: 'todo', parentId: null, archivedAt: null },
      // Excluded: unknown project
      { id: 't8', projectId: 'unknown', statusId: 'todo', parentId: null, archivedAt: null },
      // Counted: completedAt set but status is not done (preserves existing predicate)
      {
        id: 't9',
        projectId: 'home',
        statusId: 'todo',
        parentId: null,
        archivedAt: null,
        completedAt: '2026-01-02'
      }
    ] as unknown as Task[]

    expect(computeProjectTaskCounts(projects, sampleTasks)).toEqual({
      work: 3,
      home: 1
    })
  })
})
