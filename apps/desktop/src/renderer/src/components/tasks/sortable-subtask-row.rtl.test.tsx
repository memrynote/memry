import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { SortableContext } from '@dnd-kit/sortable'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { SortableSubtaskRow } from './sortable-subtask-row'
import type { Task } from '@/data/task-model'

// The row's disclosure arrows are spatial: nesting indents toward the inline
// end, so "expand" is the key toward the inline end. In RTL that is ArrowLeft.

// jsdom neither maps `dir` to `direction` nor inherits `direction`, so this
// rule stands in for the browser's UA stylesheet plus inheritance.
const DIR_RULE = '[dir="rtl"], [dir="rtl"] * { direction: rtl }'

const subtask: Task = {
  id: 'sub',
  title: 'Subtask',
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
  parentId: 'parent',
  subtaskIds: ['child'],
  createdAt: new Date('2026-01-01T00:00:00Z'),
  completedAt: null,
  archivedAt: null
}

const Row = (): React.JSX.Element => {
  const [isExpanded, setExpanded] = useState(false)
  return (
    <SortableSubtaskRow
      subtask={subtask}
      statuses={[{ id: 'todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 }]}
      parentId="parent"
      depth={1}
      progress={{ completed: 0, total: 1, percentage: 0 }}
      isExpanded={isExpanded}
      onToggleExpand={() => setExpanded((open) => !open)}
      onToggleComplete={() => {}}
      onClick={() => {}}
    />
  )
}

function renderRow(dir: 'ltr' | 'rtl'): HTMLElement {
  render(
    <div dir={dir}>
      <style>{DIR_RULE}</style>
      <DndContext>
        <SortableContext items={[subtask.id]}>
          <Row />
        </SortableContext>
      </DndContext>
    </div>
  )
  const row = screen.getByTestId('subtask-row')
  row.focus()
  return row
}

const expanded = (row: HTMLElement): boolean =>
  row.querySelector('[aria-expanded]')?.getAttribute('aria-expanded') === 'true'

describe('sortable subtask row arrow keys', () => {
  it('expands on ArrowLeft and collapses on ArrowRight in RTL', async () => {
    const user = userEvent.setup()
    const row = renderRow('rtl')

    await user.keyboard('{ArrowRight}')
    expect(expanded(row)).toBe(false)

    await user.keyboard('{ArrowLeft}')
    expect(expanded(row)).toBe(true)

    await user.keyboard('{ArrowLeft}')
    expect(expanded(row)).toBe(true)

    await user.keyboard('{ArrowRight}')
    expect(expanded(row)).toBe(false)
  })

  it('expands on ArrowRight and collapses on ArrowLeft in LTR', async () => {
    const user = userEvent.setup()
    const row = renderRow('ltr')

    await user.keyboard('{ArrowLeft}')
    expect(expanded(row)).toBe(false)

    await user.keyboard('{ArrowRight}')
    expect(expanded(row)).toBe(true)

    await user.keyboard('{ArrowLeft}')
    expect(expanded(row)).toBe(false)
  })
})
