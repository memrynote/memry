# Bulk Actions

Select many tasks and act on them in one step.

<!-- screenshot: bulk action bar with multiple tasks selected -->

## Selecting Tasks

A checkbox sits at the start of each row. It fades in when you hover the row and stays visible once a selection is active.

| How                      | Result                             |
| ------------------------ | ---------------------------------- |
| Click the row checkbox   | Toggle that row                    |
| Shift-click a row        | Range-select from the previous one |
| <kbd>⌘</kbd>-click a row | Toggle without affecting others    |

The bulk action bar appears as a floating bar at the bottom of the view with the selection count.

## Available Actions

The bar has these actions, in this order:

- **Complete** — mark every selected task done. Tasks that are already done stay as they are.
- **Priority** — Urgent, High, Medium, Low, or None (Remove priority also clears it)
- **Due date** — Today, Tomorrow, Next week, Next month, Pick a date..., or Remove due date
- **Move to** — move the selection to another project. Archived projects are not listed.
- **Archive** — archive the selection. In the Archived view this button is **Unarchive** and restores the selection instead.
- **Delete** — remove with a confirmation

The × at the end of the bar clears the selection.

## Drag the Selection

If multiple tasks are selected, dragging any of them moves the **whole selection**:

- Across kanban columns to bulk update status
- Into a different group in list view to update the grouped field
- Into another project's section in the sidebar to bulk reassign

## Undo

<kbd>⌘</kbd>+<kbd>Z</kbd> reverses the most recent bulk change within a 10-second window. The undo coverage includes:

- Status changes
- Priority changes
- Due date changes
- Deletion (restores the tasks)

After 10 seconds the action is committed and undo no longer reaches it. (You can still manually reverse, of course.) The cutoff is enforced at the moment you trigger undo, so an action that has just aged out is never replayed — whichever way you reach undo, it either runs a change that is still inside the window or does nothing.

The window closes on the 10-second mark itself, not on a rounded-off tick shortly after, so anything the app shows about the pending undo disappears at the same instant undo stops accepting it.

The undo window is app-wide, not per view. The most recent undoable action is shared across Tasks, Projects, and Calendar, so <kbd>⌘</kbd>+<kbd>Z</kbd> reverses whichever action happened last no matter where you switched to, and it expires on the same 10-second timer everywhere.

## Multi-Select Across Filters

Multi-select operates on the visible task list. If you want to act on tasks not currently visible, change filters or scope first, then select.

## Keyboard Patterns

- <kbd>⌘</kbd>+<kbd>A</kbd> selects all visible tasks (in list view)
- <kbd>Esc</kbd> clears the selection

## See Also

- [Drag & Drop](/user-guide/tasks/drag-and-drop)
- [Filters & Sorting](/user-guide/tasks/filters-sorting)
