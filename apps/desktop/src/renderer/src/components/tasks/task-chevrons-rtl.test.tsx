import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Task } from '@/data/task-model'
import type { Project, Status } from '@/data/tasks-data'
import { defaultFilters } from '@/data/tasks-data'
import { FilterDropdown } from './filters/filter-dropdown'
import { SubtaskTreeContext, type SubtaskTreeValue } from './subtask-tree/subtask-tree-context'
import { ZoomedBranchView } from './subtask-tree/zoomed-branch-view'
import { TaskSubissuesSection } from './task-subissues-section'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNoteTagsQuery: () => ({ tags: [] })
}))

vi.mock('@/components/tasks/sortable-subtask-list', () => ({
  SortableSubtaskList: () => null
}))

const MIRROR = 'rtl:rotate-180'

const statuses: Status[] = [
  { id: 'todo', name: 'Todo', color: '#6b7280', type: 'todo', order: 0 },
  { id: 'done', name: 'Done', color: '#10b981', type: 'done', order: 1 }
]

const project: Project = {
  id: 'p',
  name: 'Work',
  color: '#6366F1',
  statuses,
  isArchived: false,
  description: '',
  icon: 'folder',
  isDefault: false,
  createdAt: new Date(2026, 0, 1),
  taskCount: 0
}

const task = (id: string, parentId: string | null, subtaskIds: string[] = []): Task => ({
  id,
  title: id,
  description: '',
  projectId: 'p',
  statusId: 'todo',
  priority: 'none',
  dueDate: null,
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  linkedNoteIds: [],
  sourceNoteId: null,
  tags: [],
  parentId,
  subtaskIds,
  createdAt: new Date(2026, 0, 1),
  completedAt: null,
  archivedAt: null
})

const svgIn = (element: HTMLElement): SVGElement => {
  const svgs = element.querySelectorAll('svg')
  return svgs[svgs.length - 1]
}

const renderFilterDropdown = (): void => {
  render(
    <div dir="rtl">
      <FilterDropdown
        open
        onOpenChange={vi.fn()}
        filters={defaultFilters}
        onUpdateFilters={vi.fn()}
        onClearFilters={vi.fn()}
        tasks={[]}
        projects={[project]}
        savedFilters={[]}
        activeSavedFilterId={null}
        hasActiveFilters={false}
        onDeleteSavedFilter={vi.fn()}
        onApplySavedFilter={vi.fn()}
        onSaveFilter={vi.fn()}
        onToggleStarFilter={vi.fn()}
        statuses={[]}
      >
        <button type="button">Filters</button>
      </FilterDropdown>
    </div>
  )
}

describe('task surface chevrons in RTL', () => {
  it('mirrors the filter submenu opener chevrons', () => {
    renderFilterDropdown()
    expect(svgIn(screen.getByText('Priority').closest('button')!)).toHaveClass(MIRROR)
  })

  it('mirrors the filter panel back button and the status project picker openers', () => {
    renderFilterDropdown()
    fireEvent.click(screen.getByText('Status'))
    expect(svgIn(screen.getByRole('button', { name: 'button.back' }))).toHaveClass(MIRROR)
    expect(svgIn(screen.getByText('Work').closest('button')!)).toHaveClass(MIRROR)
  })

  it('mirrors the sub-issue progress link chevron', () => {
    render(
      <div dir="rtl">
        <TaskSubissuesSection
          subtasks={[task('child', 'parent', ['grandchild'])]}
          statuses={statuses}
          progressById={new Map([['child', { total: 2, completed: 1, percentage: 50 }]])}
          onOpenSubtask={vi.fn()}
        />
      </div>
    )
    expect(svgIn(screen.getByText('1/2'))).toHaveClass(MIRROR)
  })

  it('mirrors the zoomed branch back button chevron', () => {
    const tasks = [task('root', null, ['mid']), task('mid', 'root')]
    const tree = {
      allowNested: true,
      draftParentId: null,
      canAddUnder: () => false,
      openDraft: vi.fn()
    } as unknown as SubtaskTreeValue
    render(
      <div dir="rtl">
        {/* oxlint-disable-next-line react/jsx-no-constructed-context-values -- single-render test fixture; identity stability is irrelevant */}
        <SubtaskTreeContext.Provider value={tree}>
          <ZoomedBranchView
            task={tasks[1]}
            tasks={tasks}
            project={project}
            onZoom={vi.fn()}
            onToggleComplete={vi.fn()}
            onToggleSubtaskComplete={vi.fn()}
            onReorderSubtasks={vi.fn()}
            onTaskClick={vi.fn()}
          />
        </SubtaskTreeContext.Provider>
      </div>
    )
    expect(svgIn(screen.getByRole('button', { name: 'subtaskTree.zoom.up' }))).toHaveClass(MIRROR)
  })
})
