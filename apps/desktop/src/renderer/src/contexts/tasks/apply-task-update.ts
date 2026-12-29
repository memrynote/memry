import type { Task } from '@/data/task-model'

export function orderedSubtaskIds(children: Task[]): string[] {
  return children
    .toSorted(
      (left, right) =>
        (left.position ?? Number.MAX_SAFE_INTEGER) - (right.position ?? Number.MAX_SAFE_INTEGER) ||
        left.createdAt.getTime() - right.createdAt.getTime()
    )
    .map((child) => child.id)
}

export function refreshSubtaskOrder(tasks: Task[], parentId: string): Task[] {
  const subtaskIds = orderedSubtaskIds(tasks.filter((task) => task.parentId === parentId))
  return tasks.map((task) => (task.id === parentId ? { ...task, subtaskIds } : task))
}

export function applyTaskUpdate(prevTasks: Task[], updatedTask: Task, eventId: string): Task[] {
  const oldTask = prevTasks.find((t) => t.id === eventId)

  const taskWithPreservedDerivedState = oldTask
    ? { ...updatedTask, subtaskIds: oldTask.subtaskIds }
    : updatedTask

  let updated = prevTasks.map((t) => (t.id === eventId ? taskWithPreservedDerivedState : t))

  if (oldTask?.parentId && oldTask.parentId !== updatedTask.parentId) {
    updated = updated.map((t) =>
      t.id === oldTask.parentId
        ? { ...t, subtaskIds: t.subtaskIds.filter((id) => id !== eventId) }
        : t
    )
  }
  if (
    updatedTask.parentId &&
    (oldTask?.parentId !== updatedTask.parentId || oldTask.position !== updatedTask.position)
  ) {
    return refreshSubtaskOrder(updated, updatedTask.parentId)
  }

  return updated
}
