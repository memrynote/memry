# Folder View

A table view over a collection of notes with sortable columns and grouping. Like a database for your notes.

<!-- screenshot: folder view as a sortable table -->

## When to Use

When you want a database-like overview rather than the linear sidebar list. Especially useful when notes have **custom properties** you want to compare side-by-side.

## Columns

By default the table shows:

- Title
- Tags
- Created
- Modified

You can show / hide columns including any custom property:

- Click the **column picker** in the header
- Toggle each property on/off
- Drag headers to reorder

Property columns let you sort and filter by typed values (numbers, dates, select).

## Tasks in notes

A note in the table that carries tasks gets a chevron before its title and a count after it, such as `2/5 open`, with the earliest due date among the open tasks. A note whose tasks are all done reads `5/5 done`. A task sits under the note it was written in and under every note it is linked to as related, so a note with no task in its body still lists the tasks related to it. Archived tasks are left out, and the table only lists tasks of notes in the current folder.

Click the chevron to open the note's tasks beneath its row. Each task shows its start and due date, the first line of its description, a bell when a reminder is set, and its tags. Open tasks come first by due date, and done tasks follow.

Click a task to open its detail drawer, the same one the Tasks page uses. Click its checkbox to complete or reopen it without leaving the table. Clicking the note's title still opens the note.

The **Folder** column shows where each row sits. A note directly in the folder you are viewing shows that folder's name. A note in a subfolder shows the subfolder's path from the viewed folder, such as `/2024`, and clicking it opens that subfolder.

## The folder's own note

A note and a folder with the same name side by side, such as `Recipes.md` next
to `Recipes/`, show as one row in the sidebar (see
[A note and a folder with the same name](/guide/tour#a-note-and-a-folder-with-the-same-name)).
The note lives next to the folder, not inside it, but it is the folder's own
page, so the folder view of `Recipes/` lists `Recipes.md` as a row too.

The row behaves like any other note row. It sorts, filters, groups and counts
with the rest. Its Folder column shows where the file really sits: the folder
that holds `Recipes/`, or a dash when that is the top of the vault. Opening,
renaming, moving, tagging or deleting the row acts on the note `Recipes.md`
alone, not on the folder. A folder that holds nothing but its own note is not empty
in its folder view. **Add all from** a folder on a canvas includes the note
as well.

The same rule as the sidebar decides which note counts: the names must match
exactly, capitals included, and only a Markdown note qualifies. A PDF named
`Recipes.pdf` or a journal entry is not the folder's own note.

## Sorting

Click a header to sort by that column. Click it again to reverse the direction, and a third time to stop sorting by it.

Clicking another header adds it to the sort instead of replacing it, so you can sort by A, then B. The first column you clicked decides the order, and the next one breaks ties. While more than one column sorts, each sorted header shows a small number with its place in that order.

The sort belongs to the view, so the **List** and **Gallery** layouts show notes in the same order as the table.

## Grouping

Group rows by:

- Folder
- Tag
- Property value (e.g. all rows with `Status: Live`)

Group headers count rows and roll up subgroup counts.

## Filtering

A filter bar above the table accepts:

- Free-text search across visible columns
- Property-specific filters (e.g. `Created after: 2026-01-01`)
- Tag filters (`#tagname`)

Active filters show as chips you can dismiss.

A condition that compares a property with an empty value means "is empty" or
"is not empty". `Status == ""` matches a note whose `Status` is blank, holds
only spaces, is an empty list, or is missing from the note entirely.
`Status != ""` matches every other note. `0` and an unchecked checkbox count as
values, not as empty.

### Tag values suggest themselves

A `Tags contains` (or `does not contain`) condition does not make you remember how a tag is
spelled. Click into its value box and memrynote lists your five most-used tags, drawn as the
same coloured pills you see everywhere else. Type and the list re-ranks on each keystroke,
finding a nested tag by its last segment too — `design` surfaces `work/design`. <kbd>↑</kbd>
and <kbd>↓</kbd> move through the list, <kbd>Enter</kbd> puts the highlighted tag in the box,
and the table behind the popover narrows straight away.

### Opening a row in a background tab

Middle-click a row — in the table, list, or gallery layout — to open it in a background tab,
the same gesture the sidebar rows support. On a tag page this follows the row's kind: a task
row opens Tasks and an inbox row opens the Inbox, exactly as a normal click would.

## Gallery layout

The gallery shows each note as a card. The band at the top of a card shows the note's
[cover](/user-guide/notes/cover-image), a picture or a wash, when it has one. Otherwise it shows
the note's icon on a soft colour. A folder of books or courses with a cover on every note reads
like a shelf.

The band is short, so a tall picture such as a book jacket shows its middle. If the picture file
is missing, the card shows a wash instead.

## Chart layout

The layout toggle's last button turns the page into a chart of one property
across the notes the view shows, after its filters. Pick the property, the chart
and the range from the settings above the chart; **Date from** decides which day
each note falls on (created, modified, or a date property). Clicking a day opens
the note on it. See [Charts](/user-guide/notes/editing#charts) for what each
property type draws.

The chart is kept by the tab, not saved into the folder's views, so older
versions of memrynote on your other devices keep reading the folder's views as
before. Switch back with any other layout button.

## Inline Editing

Click any editable cell to update a property in place. Supported types:

- Text
- Number
- Date
- Select / multi-select
- Checkbox

Some fields (e.g. created date) are read-only.

### PDFs, images, and other attachments

A folder can hold PDFs, images, audio, and video alongside your notes, and they get their own rows in the table. Tags and properties live in a note's frontmatter, which only Markdown files have, so those cells are read-only on an attachment row: existing tags still display, but there is no remove control and the value cannot be edited. Renaming, moving, and opening an attachment work as usual.

### Tags with fields

The page of a [tag with fields](/user-guide/notes/tags-with-fields) lists the notes that
have the tag in their tags row, and the notes and tasks of tags that extend it (with a
small label naming that tag). Notes that only mention the tag in their text are listed
under **Mentioned in** below the table.

- A relation cell, such as a meeting's Company, opens a picker that offers only notes
  with the field's target tag, and can create one in place. A filter on a relation
  field picks its value the same way.
- A task row edits the tag's fields on the task.
- Grouping by a relation field titles each group with the linked note. Each group has
  **New … in …**, which creates a note with the tag and the group's value filled in.
  Hold <kbd>⌘</kbd> while clicking it, or press <kbd>⌘</kbd><kbd>↵</kbd> on it, to also open the
  new note in a new tab.
- Opening the table from a count under **Linked here** adds a filter such as
  "Attendees includes Ahmet Yılmaz". Remove it with its ×, or choose **Save view** to
  keep it in the view.

## Bulk Operations

Select rows with checkboxes for:

- Move to folder
- Add / remove tags (Markdown notes only)
- Set / clear properties (for editable types, Markdown notes only)
- Delete

The bulk action bar appears at the top of the table when rows are selected.

### Dragging rows onto a canvas

With a canvas open in the other half of a split view, drag a row onto it to place it as a card. Drag one of several selected rows and the whole selection goes over, laid out as a grid; rows already on that canvas are skipped. This works in every layout and on tag pages too. To add a whole folder, tag or saved view without selecting anything, use **Add card → Add all from** on the canvas (see [Cards & Links](/user-guide/canvas/cards-and-links#adding-a-whole-tag-or-folder)).

## Saved Views

The view dropdown in the toolbar shows the name of the view you are on. Open it to switch to another saved view. **New view** at the bottom of the dropdown saves the current columns, sort, group, and filters as a new view named "New view" and opens it for editing, where you can type a name. The arrow next to any view opens the same editor, with **Duplicate**, **Set as Default** and **Delete**. The default view has no **Set as Default**, and a folder's only view has no **Delete**. Folder saved views persist across restarts in the folder's `.folder.md` file and stay local to this device. Tag-scoped saved views sync to your other devices.

Opening a tag (see [Properties & Tags](/user-guide/notes/properties-tags)) shows this same folder view, scoped to that tag, with its own set of saved views — a "By status" view saved on tag `work` doesn't show up on tag `personal`. Renaming a saved view isn't available for tags yet; rename, duplicate, default, and delete all work normally.

## Breadcrumb

If you opened folder view from a folder, a breadcrumb at the top lets you navigate up to parent folders. A tag-scoped folder view shows the tag instead, as a locked `tag = <name>` filter chip that can't be removed — it defines the view.

## Staying Up To Date

A folder view refreshes itself as the vault changes, so you can keep one open in a split pane next to the note you are writing.

Rows appear, disappear, and move immediately when a note is created, renamed, moved to another folder, or deleted — whether you did it in Memry, another device did it and it arrived over sync, or you did it in Finder, Explorer, or Obsidian. Tag-scoped views update the same way when a note gains or loses the tag.

Row _contents_ — Modified, word count, properties, title, emoji — settle a few seconds after you stop typing rather than on every autosave. Which notes are listed is never delayed; only their columns are.

## See Also

- [Properties & Tags](/user-guide/notes/properties-tags)
- [Tabs & Split View](/user-guide/tabs-split-view) — folder views open as tabs
