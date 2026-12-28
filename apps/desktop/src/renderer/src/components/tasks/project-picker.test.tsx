import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { ReactElement } from 'react'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PROJECT_PICKER_VIRTUALIZE_THRESHOLD, ProjectPicker } from './project-picker'
import { useTasksOptional } from '@/contexts/tasks'
import type { Project } from '@/data/tasks-data'

vi.mock('@/contexts/tasks', () => ({
  useTasksOptional: vi.fn(),
  useTasksContext: vi.fn()
}))

const projects: Project[] = [
  {
    id: 'proj-1',
    name: 'Personal',
    description: '',
    icon: 'inbox',
    color: '#6366F1',
    statuses: [],
    isDefault: true,
    isArchived: false,
    createdAt: new Date(),
    taskCount: 5
  },
  {
    id: 'proj-2',
    name: 'Work',
    description: '',
    icon: 'briefcase',
    color: '#EF4444',
    statuses: [],
    isDefault: false,
    isArchived: false,
    createdAt: new Date(),
    taskCount: 3
  },
  {
    id: 'proj-archived',
    name: 'Old Project',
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

describe('ProjectPicker — button variant', () => {
  const onChange = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useTasksOptional).mockReturnValue({ addProject: vi.fn() } as never)
  })

  it('lists active projects and excludes archived', async () => {
    const user = userEvent.setup()
    renderWithI18n(<ProjectPicker value="proj-1" onChange={onChange} projects={projects} />)

    await user.click(screen.getByRole('combobox'))

    const labels = screen.getAllByRole('option').map((o) => o.textContent)
    expect(labels).toContain('Personal')
    expect(labels).toContain('Work')
    expect(screen.queryByText('Old Project')).not.toBeInTheDocument()
  })

  it('calls onChange with the selected project id', async () => {
    const user = userEvent.setup()
    renderWithI18n(<ProjectPicker value="proj-1" onChange={onChange} projects={projects} />)

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByText('Work'))

    expect(onChange).toHaveBeenCalledWith('proj-2')
  })

  it('marks the current project aria-selected and does not fire on reselect', async () => {
    const user = userEvent.setup()
    renderWithI18n(<ProjectPicker value="proj-1" onChange={onChange} projects={projects} />)

    await user.click(screen.getByRole('combobox'))
    const personal = screen.getAllByRole('option').find((o) => o.textContent?.includes('Personal'))!
    expect(personal).toHaveAttribute('aria-selected', 'true')

    await user.click(personal)
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('ProjectPicker — create footer', () => {
  const onChange = vi.fn()
  const addProject = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useTasksOptional).mockReturnValue({ addProject } as never)
  })

  it('shows the footer when inside tasks context (default allowCreate)', async () => {
    const user = userEvent.setup()
    renderWithI18n(<ProjectPicker value="proj-1" onChange={onChange} projects={projects} />)

    await user.click(screen.getByRole('combobox'))
    expect(screen.getByRole('button', { name: 'Create project' })).toBeInTheDocument()
  })

  it('hides the footer without tasks context', async () => {
    vi.mocked(useTasksOptional).mockReturnValue(null)
    const user = userEvent.setup()
    renderWithI18n(<ProjectPicker value="proj-1" onChange={onChange} projects={projects} />)

    await user.click(screen.getByRole('combobox'))
    expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument()
  })

  it('hides the footer when allowCreate is false', async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <ProjectPicker value="proj-1" onChange={onChange} projects={projects} allowCreate={false} />
    )

    await user.click(screen.getByRole('combobox'))
    expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument()
  })

  it('creates a project from the footer and auto-selects it', async () => {
    const user = userEvent.setup()
    renderWithI18n(<ProjectPicker value="proj-1" onChange={onChange} projects={projects} />)

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('button', { name: 'Create project' }))
    expect(screen.getByRole('heading', { name: 'Create project' })).toBeInTheDocument()

    await user.type(screen.getByPlaceholderText('Project name'), 'Roadmap')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(addProject).toHaveBeenCalledTimes(1))
    const created = addProject.mock.calls[0][0] as Project
    expect(created.name).toBe('Roadmap')
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(created.id))
  })
})

describe('ProjectPicker — badge variant', () => {
  const onChange = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useTasksOptional).mockReturnValue({ addProject: vi.fn() } as never)
  })

  it('renders a badge trigger with the project name and stops propagation', async () => {
    const parentClick = vi.fn()
    const user = userEvent.setup()
    renderWithI18n(
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
      <div onClick={parentClick}>
        <ProjectPicker
          value="proj-1"
          onChange={onChange}
          projects={projects}
          triggerVariant="badge"
        />
      </div>
    )

    const trigger = screen.getByRole('button', { name: /project:.*click to change/i })
    expect(screen.getByText('Personal')).toBeInTheDocument()
    await user.click(trigger)
    expect(parentClick).not.toHaveBeenCalled()
  })

  it('hides the create footer by default in badge variant unless allowCreate', async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <ProjectPicker
        value="proj-1"
        onChange={onChange}
        projects={projects}
        triggerVariant="badge"
        allowCreate={false}
      />
    )

    await user.click(screen.getByRole('button', { name: /project:.*click to change/i }))
    expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument()
  })
})

describe('ProjectPicker — all option, search, counts, actions', () => {
  const onChange = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useTasksOptional).mockReturnValue({ addProject: vi.fn() } as never)
  })

  it('renders the All projects option and maps it to null on change', async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <ProjectPicker value="proj-1" onChange={onChange} projects={projects} includeAllOption />
    )

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByText('All projects'))

    expect(onChange).toHaveBeenCalledWith(null)
  })

  it('marks the All option selected when value is null', async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <ProjectPicker value={null} onChange={onChange} projects={projects} includeAllOption />
    )

    await user.click(screen.getByRole('combobox'))
    const allOption = screen
      .getAllByRole('option')
      .find((o) => o.textContent?.includes('All projects'))!
    expect(allOption).toHaveAttribute('aria-selected', 'true')
  })

  it('filters the list with the search box', async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <ProjectPicker value="proj-1" onChange={onChange} projects={projects} searchable />
    )

    await user.click(screen.getByRole('combobox'))
    await user.type(screen.getByRole('textbox'), 'work')

    const labels = screen.getAllByRole('option').map((o) => o.textContent)
    expect(labels.some((l) => l?.includes('Work'))).toBe(true)
    expect(labels.some((l) => l?.includes('Personal'))).toBe(false)
  })

  it('shows per-project counts and a per-row actions slot', async () => {
    const user = userEvent.setup()
    renderWithI18n(
      <ProjectPicker
        value="proj-1"
        onChange={onChange}
        projects={projects}
        showCounts
        taskCountByProject={{ 'proj-1': 7, 'proj-2': 0 }}
        renderItemActions={(p) => <span data-testid={`actions-${p.id}`}>•</span>}
      />
    )

    await user.click(screen.getByRole('combobox'))
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByTestId('actions-proj-1')).toBeInTheDocument()
    expect(screen.getByTestId('actions-proj-2')).toBeInTheDocument()
  })
})

describe('ProjectPicker — default project toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useTasksOptional).mockReturnValue({ addProject: vi.fn() } as never)
  })

  const renderWithDefault = (defaultProjectId: string | null) => {
    const onChange = vi.fn()
    const onDefaultProjectChange = vi.fn()
    renderWithI18n(
      <ProjectPicker
        value={null}
        onChange={onChange}
        projects={projects}
        includeAllOption
        defaultProjectId={defaultProjectId}
        onDefaultProjectChange={onDefaultProjectChange}
      />
    )
    return { onChange, onDefaultProjectChange }
  }

  const toggleFor = (name: string) =>
    screen.getByRole('button', { name: `Open Tasks on ${name} by default` })

  it('sets a row as default without selecting it or closing the list', async () => {
    const user = userEvent.setup()
    const { onChange, onDefaultProjectChange } = renderWithDefault(null)

    await user.click(screen.getByRole('combobox'))
    await user.click(toggleFor('Work'))

    expect(onDefaultProjectChange).toHaveBeenCalledWith('proj-2')
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('option', { name: /Work/ })).toBeInTheDocument()
  })

  it('sets the default from the keyboard', async () => {
    const user = userEvent.setup()
    const { onChange, onDefaultProjectChange } = renderWithDefault(null)

    await user.click(screen.getByRole('combobox'))
    toggleFor('Personal').focus()
    await user.keyboard('{Enter}')

    expect(onDefaultProjectChange).toHaveBeenCalledWith('proj-1')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('marks the current default and clears it back to All projects', async () => {
    const user = userEvent.setup()
    const { onDefaultProjectChange } = renderWithDefault('proj-2')

    await user.click(screen.getByRole('combobox'))
    expect(toggleFor('Work')).toHaveAttribute('aria-pressed', 'true')
    expect(toggleFor('All projects')).toHaveAttribute('aria-pressed', 'false')

    await user.click(toggleFor('Work'))

    expect(onDefaultProjectChange).toHaveBeenCalledWith(null)
  })

  it('treats a default on an archived project as All projects', async () => {
    const user = userEvent.setup()
    renderWithDefault('proj-archived')

    await user.click(screen.getByRole('combobox'))
    expect(toggleFor('All projects')).toHaveAttribute('aria-pressed', 'true')
    expect(toggleFor('Work')).toHaveAttribute('aria-pressed', 'false')
  })

  it('exposes native title tooltip text without mounting Radix tooltips per row', async () => {
    const user = userEvent.setup()
    renderWithDefault('proj-2')

    await user.click(screen.getByRole('combobox'))
    expect(toggleFor('Work')).toHaveAttribute('title', 'Default project')
    expect(toggleFor('Personal')).toHaveAttribute('title', 'Set as default')
  })
})

describe('ProjectPicker — virtualization', () => {
  const makeManyProjects = (count: number): Project[] =>
    Array.from({ length: count }, (_, idx) => ({
      id: `proj-${idx}`,
      name: `Project ${String(idx).padStart(3, '0')}`,
      description: '',
      icon: 'inbox',
      color: '#6366F1',
      statuses: [],
      isDefault: false,
      isArchived: false,
      createdAt: new Date(),
      taskCount: idx
    }))

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useTasksOptional).mockReturnValue({ addProject: vi.fn() } as never)
  })

  it('stays inline below threshold and virtualizes at and above threshold', async () => {
    const user = userEvent.setup()
    const belowProjects = makeManyProjects(PROJECT_PICKER_VIRTUALIZE_THRESHOLD - 1)
    const { unmount } = renderWithI18n(
      <ProjectPicker value="proj-0" onChange={vi.fn()} projects={belowProjects} />
    )

    await user.click(screen.getByRole('combobox'))
    expect(screen.queryByTestId('project-picker-virtual')).not.toBeInTheDocument()
    expect(screen.getAllByRole('option')).toHaveLength(PROJECT_PICKER_VIRTUALIZE_THRESHOLD - 1)
    unmount()

    const aboveProjects = makeManyProjects(120)
    renderWithI18n(
      <ProjectPicker value="proj-0" onChange={vi.fn()} projects={aboveProjects} searchable />
    )

    await user.click(screen.getByRole('combobox'))
    expect(screen.getByTestId('project-picker-virtual')).toBeInTheDocument()
    const renderedOptions = screen.getAllByRole('option')
    expect(renderedOptions.length).toBeGreaterThan(0)
    expect(renderedOptions.length).toBeLessThan(40)
    expect(renderedOptions[0]).toHaveAttribute('aria-setsize', '120')
    expect(renderedOptions[0]).toHaveAttribute('aria-posinset', '1')
  })

  it('pins a selected project below the fold and navigates virtualized rows with keyboard', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const manyProjects = makeManyProjects(100)

    renderWithI18n(
      <ProjectPicker value="proj-0" onChange={onChange} projects={manyProjects} searchable />
    )

    await user.click(screen.getByRole('combobox'))
    const content = document.querySelector<HTMLElement>('[data-slot="picker-content"]')!
    const firstOption = screen.getByRole('option', { name: /Project 000/ })
    firstOption.focus()

    // ArrowUp wraps to the very last virtualized project (Project 099).
    fireEvent.keyDown(content, { key: 'ArrowUp' })
    await waitFor(() => {
      const lastOption = screen.getByRole('option', { name: /Project 099/ })
      expect(lastOption).toHaveFocus()
      expect(lastOption).toHaveAttribute('aria-posinset', '100')
    })

    // Home jumps back to Project 000, End jumps to Project 099.
    fireEvent.keyDown(content, { key: 'Home' })
    await waitFor(() => expect(screen.getByRole('option', { name: /Project 000/ })).toHaveFocus())

    fireEvent.keyDown(content, { key: 'End' })
    await waitFor(() => expect(screen.getByRole('option', { name: /Project 099/ })).toHaveFocus())

    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith('proj-99')
  })

  it('resets scroll offset when filtering across and within the virtualization threshold', async () => {
    const user = userEvent.setup()
    const manyProjects = makeManyProjects(100)

    renderWithI18n(
      <ProjectPicker value="proj-0" onChange={vi.fn()} projects={manyProjects} searchable />
    )

    await user.click(screen.getByRole('combobox'))
    const listbox = screen.getByRole('listbox')
    listbox.scrollTop = 420

    const input = screen.getByRole('textbox')
    // Narrow from 100 -> 10 (crosses below threshold)
    await user.type(input, '09')
    expect(screen.queryByTestId('project-picker-virtual')).not.toBeInTheDocument()
    expect(listbox.scrollTop).toBe(0)

    // Clear query back to 100 (crosses back above threshold)
    listbox.scrollTop = 100
    await user.clear(input)
    expect(screen.getByTestId('project-picker-virtual')).toBeInTheDocument()
    expect(listbox.scrollTop).toBe(0)
  })

  it('keeps scrollTop at 0 across 50 -> 5 -> 50 and 50 -> 0 -> 50 transitions when selected project is below the fold', async () => {
    const user = userEvent.setup()
    const fiftyProjects = makeManyProjects(50)

    renderWithI18n(
      <ProjectPicker value="proj-40" onChange={vi.fn()} projects={fiftyProjects} searchable />
    )

    await user.click(screen.getByRole('combobox'))
    const input = screen.getByRole('textbox')

    // 50 -> 10 (below threshold) -> 50
    await user.type(input, '04')
    expect(screen.queryByTestId('project-picker-virtual')).not.toBeInTheDocument()
    await user.clear(input)
    expect(screen.getByTestId('project-picker-virtual')).toBeInTheDocument()
    expect(screen.getByRole('listbox').scrollTop).toBe(0)

    // 50 -> 0 (empty state) -> 50
    await user.type(input, 'zzz-no-match')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await user.clear(input)
    expect(screen.getByTestId('project-picker-virtual')).toBeInTheDocument()
    expect(screen.getByRole('listbox').scrollTop).toBe(0)
  })

  it('unpins a keyboard-focused distant row when searchQuery changes while staying virtualized and ignores modified keys', async () => {
    const user = userEvent.setup()
    const manyProjects = makeManyProjects(100)

    renderWithI18n(
      <ProjectPicker value="proj-0" onChange={vi.fn()} projects={manyProjects} searchable />
    )

    await user.click(screen.getByRole('combobox'))
    const content = document.querySelector<HTMLElement>('[data-slot="picker-content"]')!
    const firstOption = screen.getByRole('option', { name: /Project 000/ })
    firstOption.focus()

    // Modified End should not hijack virtualized keyboard navigation.
    fireEvent.keyDown(content, { key: 'End', metaKey: true })
    expect(firstOption).toHaveFocus()

    // End pins Project 099.
    fireEvent.keyDown(content, { key: 'End' })
    await waitFor(() => expect(screen.getByRole('option', { name: /Project 099/ })).toHaveFocus())

    // Filtering while remaining virtualized (100 -> 100 matching 'Project') resets scroll & unpins Project 099.
    const input = screen.getByRole('textbox')
    await user.type(input, 'Project')
    expect(screen.getByTestId('project-picker-virtual')).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Project 099/ })).not.toBeInTheDocument()
  })
})
