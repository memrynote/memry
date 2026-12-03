# Filters & Sorting

Filter, sort, and group tasks. Save filter sets you reuse.

<!-- screenshot: filter bar with active filters and saved filters dropdown -->

## Filter Bar

Above every task view. The **Filter** menu offers:

- **Priority** — Urgent / High / Medium / Low / None
- **Status** — multi-select
- **Due date** — overdue, today, this week, no date, custom range
- **Project** — multi-select
- **Location** — folders and notes, multi-select
- **Tags** — multi-select

Active filters render as removable chips so you can see the current scope at a glance.

### How the Tag Filter Matches

Selecting several tags shows tasks carrying **any** of them, not only tasks carrying all of
them. Picking `MIT` and `errand` gives you both sets together — the same "any of these"
behaviour as the Status, Priority, and Project filters.

Tag matching ignores case, so `MIT` and `mit` are one tag. The filter matches tags exactly:
filtering on `work` will not pull in tasks tagged `work/urgent`. (The tag view in the
sidebar does include those — see [Properties & Tags](/user-guide/notes/properties-tags).)

### Filtering by Folder or Note

**Location** lists the folders and notes in your vault that hold tasks, as a tree, with the
number of tasks under each. Folders and notes show the icon you gave them in the sidebar. A
long list scrolls while the search box stays at the top. Type to search by name.

- Picking a folder shows tasks from every note in it, subfolders included.
- Picking a note shows the tasks written in it and the tasks linked to it.
- Several picks combine as **any of these**, like the other filters. Location and Project
  are separate: a task in a note under `House/` that belongs to the Garden project shows up
  when you filter by `House`.

The same filter is one click away from the sidebar: right-click a folder or note and choose
**Show Tasks**. Tasks opens on **All** projects with only that location set. From there you
can add filters, or save the result as a filter.

A saved Location filter keeps the folder's path. Rename or move the folder and the saved
filter stops matching; pick the folder again and re-save.

### Finding Tasks With No Due Date

The **Due date** filter opens on a calendar, with **No due date** as the first row above it.
Pick it and the list narrows to tasks that carry no date at all — the one set every date
scope hides, since [Today, Tomorrow, and Next 7 days](/user-guide/tasks/list-vs-kanban) are
all due-date windows. Pick the row again to go back to any due date.

Two things to know:

- The scope dropdown still applies. **No due date** inside **Today** matches nothing by
  construction; the page says so and offers to clear the filters. Set the scope to **All**.
- Save it (see below) and the Home dashboard's Tasks widget can point at it, which is how
  undated work gets a permanent home on the dashboard — see
  [Home Dashboard](/user-guide/home-dashboard).

### Seeing Archived Tasks

Archived tasks are hidden from every ordinary view. To see them, open the scope dropdown —
the one holding **All**, **Today**, **Tomorrow**, and **Next 7 days** — and pick
**Archived**. The list then shows archived tasks only, with their count next to the scope
name, and the project scope still applies.

The archived scope is list-only; Kanban groups by status, which the archive has no use for.
Your list-or-board choice is remembered, so leaving the scope puts the board back.

To bring a task back:

- **From the list** — select one or more tasks and click **Unarchive** in the bulk action
  bar, where **Archive** normally sits.
- **From the task** — open it and click **Unarchive** at the bottom of the detail panel.

Unarchiving restores the task to the status and project it had when you archived it. A task
opened from global search lands in the detail panel, so an archived task found that way can
be restored without switching scope first.

## Advanced Filter

The chips above combine one way: a task must pass every filter, and any of the values inside
one. When you need **or** across filters, or **not**, open **Filter → Advanced filter…**.

The builder opens with your chips already turned into rules, so the list does not change.
Each rule is a field, an operator, and a value:

| Field                               | Operators                                                             |
| ----------------------------------- | --------------------------------------------------------------------- |
| Title                               | contains, does not contain                                            |
| Status, Priority, Project, Location | is any of, is none of                                                 |
| Tags                                | has any of, has all of, has none of, is empty, is not empty           |
| Due date                            | is, is not (a preset such as Overdue or This week, or a custom range) |
| Repeats, Has time                   | is                                                                    |

**Match all / any / none** at the top decides how the rules combine: every rule, at least one,
or no rule at all. **Add group** adds a block of rules with its own match, which is how you
write "Urgent, **or** tagged `work` **and** High priority". A group set to **none** excludes
what it describes: "not (`#someday` or Low priority)".

The footer counts the tasks that match as you edit. A rule with no value yet is skipped, not
treated as matching nothing, and the footer says how many are skipped.

Close the builder and the rules read back as one sentence in the filter bar, for example
`Priority Urgent or not ( Tags #work or Priority High )`. Click it to edit, or its **×** to
remove the rules. Search and the scope dropdown stay separate and still apply.

### Saving Rules

**Save** stores the rules with the rest of the filter, and the saved filter syncs to your other
devices with its rules intact.

Your iPhone has the same builder, under **Advanced filter** in the filter sheet, and a filter
saved on one device applies its rules on the other.

A device on an older version of MemryNote shows the saved filter without its rules, so it
matches more tasks there. Starring or renaming it on that device does not remove the rules.
The same holds the other way: a rule written by a newer version shows as **Rule from a newer
version** and is skipped until you update.

## Saved Filters

Save the current combination of filters under a name. Saved filters appear in a dropdown in the toolbar and can be set as the default view for a project.

Useful patterns:

- "Today's High-priority"
- "Overdue & no project"
- "This week's writing tasks" (project filter + tag filter)

## Group and Sort

One picker sets both how the list is grouped and how it is sorted. It is the **Group by**
button (the layers icon) in the toolbar, right after **Filter**. The button is highlighted
when the picker is not on its default, Due date ascending. Pick one field:

- Priority
- Status
- Due date (overdue, today, tomorrow, this week, later, no date) — the default
- Created (today, yesterday, this week, earlier)
- Title — alphabetical, as one list with no group headers
- Project
- Folder — the vault folder of the note a task came from
- Note — the note itself

The field you pick groups the list and sorts it. Picking **Priority**, for example, gives one
header per priority with Urgent at the top. You cannot group by one field and sort by another,
and there is no Updated date option.

The **Ascending / Descending** switch at the bottom of the picker flips the order of the groups
and of the rows inside them.

Group headers show counts. Subtask progress rolls up to the group level when applicable.

### Folder and Note

A task written inside a note belongs to that note, and through it to a folder. Grouping by
**Folder** lays the task list out along your vault structure: one header per folder, ordered by
path so a folder sits next to its subfolders. Grouping by **Note** does the same one level down,
one header per source note, ordered by folder and then note title. Inside a note's group, tasks
follow the order they have in the note, so reordering task blocks in the note reorders them here.
Tasks only linked to the note, not written in it, come after them.

A task typed in the Tasks page has no source note. If it is linked to one, it is filed under that
note; otherwise it lands in **No note** at the bottom of the list. Notes that sit directly in the
vault root are grouped under **Vault root**, just above it.

Both are read-only groupings: dragging a task onto a folder or note header does nothing, because a
folder is not a field of the task. To move a task between folders, move the note it lives in.

## Filter + Sort + Group Together

All three compose. Example combinations:

- **Group by Project, Filter to Open** — what's on each project's plate
- **Group by Due date, Filter to Urgent and High priority** — your week ahead, important work only
- **Filter to High priority, Group by Created** — what's been waiting
- **Group by Folder, Filter to Open** — what is still open per area of the vault

## URL / Tab State

Filters, sort, and grouping persist per tab. Closing and reopening a tab restores the same scope.

## See Also

- [Capturing Tasks](/user-guide/tasks/capturing)
- [List vs Kanban](/user-guide/tasks/list-vs-kanban)
