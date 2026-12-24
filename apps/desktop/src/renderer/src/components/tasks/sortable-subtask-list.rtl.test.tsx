import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SortableSubtaskList } from './sortable-subtask-list'
import {
  SubtaskTreeContext,
  type SubtaskTreeValue
} from '@/components/tasks/subtask-tree/subtask-tree-context'
import type { Task } from '@/data/task-model'

type DragEvent = {
  active: { id: string }
  over: { id: string } | null
  delta: { x: number; y: number }
}

const mockDnd = vi.hoisted(() => ({ dragEnd: null as ((event: DragEvent) => void) | null }))

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({
    children,
    onDragEnd
  }: {
    children: React.ReactNode
    onDragEnd: (event: DragEvent) => void
  }) => {
    mockDnd.dragEnd = onDragEnd
    return <>{children}</>
  },
  closestCenter: vi.fn(),
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn(() => [])
}))

vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  sortableKeyboardCoordinates: vi.fn(),
  verticalListSortingStrategy: vi.fn()
}))

vi.mock('@dnd-kit/modifiers', () => ({ restrictToParentElement: vi.fn() }))

vi.mock('@/components/tasks/sortable-subtask-row', () => ({
  SortableSubtaskRow: ({ subtask }: { subtask: Task }) => <div>{subtask.title}</div>
}))

const makeTask = (id: string, parentId: string | null): Task => ({
  id,
  title: id,
  description: '',
  projectId: 'project-1',
  statusId: 'todo',
  priority: 'none',
  dueDate: null,
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  tags: [],
  linkedNoteIds: [],
  sourceNoteId: null,
  parentId,
  subtaskIds: [],
  createdAt: new Date('2026-01-01T00:00:00Z'),
  completedAt: null,
  archivedAt: null
})

const treeStub = (moveUnder: SubtaskTreeValue['moveUnder']): SubtaskTreeValue =>
  ({ canMoveUnder: () => true, moveUnder, draftParentId: null }) as Pick<
    SubtaskTreeValue,
    'canMoveUnder' | 'moveUnder' | 'draftParentId'
  > as SubtaskTreeValue

/** Drops `b` in place, `x` pixels sideways, in a list `a, b` under top-level `p`. */
const dropSideways = (x: number): SubtaskTreeValue['moveUnder'] => {
  const moveUnder = vi.fn<SubtaskTreeValue['moveUnder']>()
  const tree = treeStub(moveUnder)
  const subtasks = [makeTask('a', 'p'), makeTask('b', 'p')]
  render(
    <SubtaskTreeContext.Provider value={tree}>
      <SortableSubtaskList
        parent={makeTask('p', null)}
        subtasks={subtasks}
        allTasks={subtasks}
        statuses={[]}
        onReorder={vi.fn()}
        onToggleComplete={vi.fn()}
      />
    </SubtaskTreeContext.Provider>
  )
  act(() => mockDnd.dragEnd?.({ active: { id: 'b' }, over: { id: 'b' }, delta: { x, y: 0 } }))
  return moveUnder
}

describe('SortableSubtaskList sideways drop', () => {
  afterEach(() => {
    document.documentElement.dir = ''
  })

  it('nests on a step right and un-nests on a step left in LTR', () => {
    document.documentElement.dir = 'ltr'
    expect(dropSideways(30)).toHaveBeenCalledWith('b', 'a')
    expect(dropSideways(-30)).toHaveBeenCalledWith('b', null)
  })

  it('nests on a step left, toward the indent, in RTL', () => {
    document.documentElement.dir = 'rtl'
    expect(dropSideways(-30)).toHaveBeenCalledWith('b', 'a')
  })

  it('un-nests on a step right in RTL', () => {
    document.documentElement.dir = 'rtl'
    expect(dropSideways(30)).toHaveBeenCalledWith('b', null)
  })
})
