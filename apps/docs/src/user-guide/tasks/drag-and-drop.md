# Drag & Drop

Reorder tasks, move them between groups, statuses and projects, and reorder projects.

<!-- screenshot: a task being dragged across kanban columns -->

## In List View

| Drag                                | Effect                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------- |
| Within a list / group               | Reorder                                                                 |
| Cross-group drag                    | Updates the grouping field (status, priority, due-date bucket, project) |
| To another project in the sidebar   | Move to that project                                                    |
| Onto another task in the same group | Reorder: the task lands above or below that task                        |
| Onto a task in another group        | Move to that group, at that task's position                             |

## In Kanban View

| Drag                 | Effect                                                               |
| -------------------- | -------------------------------------------------------------------- |
| Within a column      | Reorder                                                              |
| To another column    | Update status                                                        |
| Onto a card          | Reorder in that card's column, or move to it at that card's position |
| To the column header | Append to that column                                                |

## Multi-Select Drag

Select multiple tasks first, then drag any of them. The whole selection moves together. See [Bulk Actions](/user-guide/tasks/bulk-actions) for selecting tasks.

## Nesting Tasks

Dropping a task straight onto another task never makes it a subtask: the drop reorders it, or moves it to the other task's group or column. To change a task's parent, use **Move under…** (<kbd>Shift</kbd>+<kbd>M</kbd>) or the right-click menu, or drag a row sideways inside an expanded subtask list. See [Moving a Task Under Another](/user-guide/tasks/subtasks-recurrence#moving-a-task-under-another).

## Project Reorder

Drag projects in the sidebar to reorder them. The order persists locally and syncs across devices.

## Drop Indicators

In List view, a horizontal line with a dot at its start appears at the top or bottom edge of a row to show where the task will land. The line has no indented form, because a drop on a row never nests the task. A sideways drag inside a subtask list shows a label on the row instead, naming where it will land. In Kanban view the cards move apart to make room, and the target column is highlighted.

## Keyboard Alternatives

For accessibility:

- Use the row context menu to set status / priority / project
- Use [Bulk Actions](/user-guide/tasks/bulk-actions) for multi-row changes without dragging
- Use [Hint Mode](/user-guide/keyboard-shortcuts#hint-mode) to operate without a mouse

## Edge Cases

- **Recurring task** — dragging changes the **series** unless you've started editing only the current occurrence
- **Drop on a status that doesn't exist for the project** — silently rejected; the row snaps back

## See Also

- [List vs Kanban](/user-guide/tasks/list-vs-kanban)
- [Bulk Actions](/user-guide/tasks/bulk-actions)
- [Subtasks & Recurrence](/user-guide/tasks/subtasks-recurrence)
