import { useMemo, useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeleteParentDialog } from '@/components/tasks/dialogs/delete-parent-dialog'
import type { Task } from '@/data/task-model'
import { SubtaskTreeContext, type SubtaskTreeValue } from './subtask-tree-context'
import { TaskRowMenu } from './task-row-menu'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

const parent: Task = {
  id: 'parent',
  title: 'Parent',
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
  parentId: null,
  subtaskIds: ['a', 'b'],
  createdAt: new Date(2026, 0, 1),
  completedAt: null,
  archivedAt: null
}

const FADE_MS = 150

/**
 * The menu fades out as it does in the app: Radix keeps a closed menu mounted until its exit
 * animation ends, which jsdom never runs on its own.
 */
function fadeMenusOut(): void {
  if (typeof CSS === 'undefined' || !CSS.escape) vi.stubGlobal('CSS', { escape: (s: string) => s })
  const real = window.getComputedStyle.bind(window)
  const fading = new WeakSet<Element>()
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const styles = real(el, pseudo)
    if (!el.hasAttribute('data-radix-menu-content')) return styles
    // Live, as a browser's is: Radix reads the name it captured at mount when the menu closes.
    Object.defineProperty(styles, 'animationName', {
      get: () => {
        if (el.getAttribute('data-state') !== 'closed') return 'enter'
        if (!fading.has(el)) {
          fading.add(el)
          setTimeout(() => {
            const end = new Event('animationend')
            Object.defineProperty(end, 'animationName', { value: 'exit' })
            el.dispatchEvent(end)
          }, FADE_MS)
        }
        return 'exit'
      }
    })
    return styles
  })
}

/** The Tasks page's delete flow: the row's menu asks through the dialog, and the delete removes the row. */
function Host({ onOther }: { onOther: () => void }): React.JSX.Element {
  const [rows, setRows] = useState([parent])
  const [pendingId, setPendingId] = useState<string | null>(null)
  const pending = rows.find((row) => row.id === pendingId) ?? null
  const tree = useMemo(
    () =>
      ({
        canAddUnder: () => false,
        canMoveUnder: () => false,
        parentOf: () => null,
        deleteTask: (id: string) => setPendingId(id)
      }) as unknown as SubtaskTreeValue,
    []
  )
  return (
    <SubtaskTreeContext.Provider value={tree}>
      <button onClick={onOther}>Other</button>
      {rows.map((row) => (
        <TaskRowMenu key={row.id} task={row}>
          <div>{row.title}</div>
        </TaskRowMenu>
      ))}
      <DeleteParentDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPendingId(null)
        }}
        parent={pending}
        branch={{ direct: 2, deeper: 0, open: 2 }}
        // The row leaves on the task cache's next notification, after the dialog has closed.
        onConfirm={() => setTimeout(() => setRows([]), 0)}
      />
    </SubtaskTreeContext.Provider>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('TaskRowMenu', () => {
  it('leaves the app clickable after a delete answered while the menu still fades out', async () => {
    fadeMenusOut()
    const onOther = vi.fn()
    const user = userEvent.setup()
    render(<Host onOther={onOther} />)

    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Parent') })
    await user.click(screen.getByRole('menuitem', { name: 'subtaskTree.menu.delete' }))
    // Answered as soon as it shows, as Enter on the focused "Keep subtasks" does.
    await user.click(
      await screen.findByRole('button', { name: 'subtaskTree.deleteParent.keepSubtasks' })
    )

    await waitFor(() => expect(screen.queryByText('Parent')).toBeNull())
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'Other' }))
    expect(onOther).toHaveBeenCalledOnce()
  })
})
