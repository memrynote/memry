# Properties & Tags

Add structured metadata to notes with custom **properties** and free-form **tags**.

<!-- screenshot: properties panel and tags row at the top of a note -->

Hover below the note title and choose **Add details** to add a tag, a property, another name, or a cover. Once a note has tags, add more with the + button at the end of the tags row. Once it has properties, add more with **Add property** under the list.

## Tags Row

A row under the title shows the note's free-form labels.

- Click the tag area to add a tag
- Comma or space confirms
- Tags are global — the same tag on two notes is the same tag
- Tags keep the capitalization you type (`#Work` stays `#Work`), but identity is case-insensitive: `#Work` and `#work` are the same tag with one color and one combined count. This also applies to imported notes — an Obsidian vault's tag casing survives the import.
- Typing `#tag` in the body of a note or journal entry adds the tag to the row and shows it as a colored chip in the text. A [tag with fields](/user-guide/notes/tags-with-fields#which-notes-get-the-fields) is the exception: typed in the text, it stays a label and is not added to the row. The chip is saved as plain `#tag` in the file and comes back as a chip when you reopen the note. A `#tag` holds letters in any language, digits, `-` or `_`, with `/` for a child tag, and needs at least one letter: `#프로젝트`, `#проект`, `#2024년` and `#a2024` become chips, `#2024` stays text. With an input method (Korean, Japanese, Chinese), the chip appears once you commit the text. A `#tag` inside inline code stays literal text, and one inside bold or italic text keeps its formatting and shows as text.

Tags appear in the sidebar **Tags** section, grouped by category (see
[Tag Categories](#tag-categories) below). Click any tag — in the sidebar, on a note, or in
the tag hub — to open its own tab: the same [Folder View](/user-guide/folder-view), scoped to
that tag, listing every note, task, and inbox item that carries it. Filter by `kind` (notes /
tasks / inbox) alongside any other property. See [Capturing Tasks](/user-guide/tasks/capturing)
for tagging tasks.

The tag itself shows as a locked `tag = <name>` filter chip — it defines the view and can't be
removed, unlike every other filter you add. The tag page includes nested tags: opening `work`
also lists items tagged `work/urgent`. (The task filter bar matches exactly, so filtering tasks
on `work` there won't include `work/urgent`.)

A tag's saved views (columns, sort, group, filters) are scoped to that tag — a "By status" view
saved on `work` doesn't show up on `personal` — and sync to your other devices along with the
tag itself. See [Saved Views](/user-guide/folder-view#saved-views).

### Tags on iPhone

The **Notes** tab lists your ten most-used tags as colored chips under **Bookmarks**; **Show
all** opens every tag with a search field. Collections, Bookmarks and Tags each fold away when
you tap their title. Tap a tag — there, or a `#tag` in a note — to open its page: its notes,
with the same sort and date grouping as a folder. The `+` button makes a new note carrying the
tag, and the `#` menu renames, recolors, merges or deletes the tag. A `#tag` typed as plain text
shows and opens as a tag on iPhone too.

### Renaming or Deleting Tags

Manage tags globally from [Settings → Tags](/user-guide/settings#tags), or open a tag's own
page and use its header menu to rename, recolor, or delete it directly. Renames apply across
every note.

A rename changes the `tags:` list of each note and every `#tag` written in the text of your
notes and journal entries, including notes you have open. Only whole tags change: renaming
`person` leaves `#personal` alone, and a `#tag` inside code stays as written. A delete changes
the `tags:` list only, so a `#tag` in the text stays until you edit it.

If the new name can't be typed as a `#tag` (it has a space or punctuation, or holds no letter
at all, like `2024`), the rename still changes the `tags:` lists, but `#tags` in the text
keep the old name, and Memry tells you so. A rename runs one note at a time, and a toast
counts the notes as it goes. If Memry quits partway, it finishes the rename the next time the
vault opens.

A note the rename can't update, for example one whose frontmatter doesn't parse, keeps the old
name. A warning names the first of those notes and offers **Stop this rename**. Renaming the same
tag to the same name again tries them once more. Until that rename finishes or you stop it,
Memry refuses every other rename, merge and delete and shows the same warning. Stopping keeps
the new name on the notes the rename updated and the old name on the ones it left.

A merge or a delete that can't update a note leaves the tag on that note and warns, naming the
first notes it left. Merging or deleting the tag again finishes them. When a note's file has to
be fixed first, the warning says so.

Tag names match ignoring letter case in every language: `Work` and `work` are one tag, and so
are `Ünal` and `ünal`, or `İş` and `iş`. The dotless `ı` stays its own letter, so `ışık` and
`işik` are two tags. If an older version left two tags that now count as one, Memry merges
them the next time you open the vault and keeps the colors, icons and fields.

Renaming a tag renames its child tags too: `person` to `people` also turns `person/vip` into
`people/vip`, with their colors, icons, views and fields. If the new name, or a child's new
name, already exists, the two merge as they do with **Merge**: the existing tag keeps its color
and fields, and the renamed tag's notes and tasks join it.

Renaming, merging or deleting a tag carries across your **tasks** too: a task tagged `MIT`
becomes `focus` when you rename `MIT` to `focus`, and loses the tag when you delete `MIT`. To
retag a task directly, edit it in the task detail drawer.

A rename or merge also updates every other tag that points at the renamed one: a tag that
[extends](/user-guide/notes/tags-with-fields#extends) it, or a relation field that offers its
notes. Deleting a tag leaves those links in place, and they work again if a tag with that
name comes back. Renaming a tag's field is a separate action that renames a frontmatter key;
see [Tags With Fields](/user-guide/notes/tags-with-fields#fields).

### Tag Icons

Give any tag a custom icon to tell it apart at a glance. In [Settings → Tags](/user-guide/settings#tags), click the icon next to a tag name and pick an emoji or icon (or clear it to fall back to the default). The icon is stored on the tag and syncs across your devices.

You can also set a tag's icon straight from its own page: click the chip in the page header. Once set, the icon shows everywhere the tag appears — the sidebar tag list, the tag chips on a note or journal entry, and inline `#tags` in the editor.

## Tag Categories

Group related tags together and give the sidebar a stable, deliberate order. Open the **tag
hub** to manage categories and tags in one place — either from the grid icon next to the
sidebar's **Tags** section header, or by picking **Tags** in the create menu (the chevron
beside the sidebar's **New** button, and the **+** on the tab bar).

- **New category** — click **New category**, name it, press Enter.
- **New tag** — click **New tag** in the hub, name it, and pick a starting color. (You can
  still create a tag the usual way, by typing `#tag` on a note or in the tags row — this is
  just a second entry point that lets you place it in a category up front.) The tag appears
  in the hub straight away with a count of 0 and stays there until you use it, so you can lay
  out a set of tags before writing anything. It keeps the capitalisation you typed —
  `Reading` stays `Reading` — and because tag names ignore case, typing `reading` afterwards
  reopens the same tag rather than making a second one. Until a note or task uses it, an
  empty tag shows in the hub, in tag pickers, and in the editor's `#` autocomplete, but not in
  the sidebar's Tags section, which lists the tags actually in use.
- **Rename or delete a category** — hover its heading for the pencil and trash icons.
  Deleting a category does not delete its tags; they fall back to **Uncategorized**.
- **Reorder** — drag a category to reorder categories, or drag a tag chip between or within
  categories to change its category and its position at the same time.
- **Search** — the hub's search box filters both category and tag names as you type.
- **A–Z view** — the **Categories / A–Z** toggle in the hub's toolbar switches to one flat list of every tag, sorted alphabetically in your language's order, each with its count. Dragging is off in this view; search still filters it. Each tab remembers the view you picked.

The sidebar's Tags section mirrors the hub's categories and order. Its sort control defaults
to **Manual** (the hub's drag order), with Most used, Least used, A → Z, and Z → A as
alternatives. A tag with no category — or one whose category was deleted on another device
before this one synced — shows under **Uncategorized** rather than disappearing.

Categories and each tag's category/position sync across your devices like everything else in
the vault.

## Properties Panel

A collapsible section under the title for **structured** metadata. Properties are typed and reusable.

### Property Types

| Type         | Use for                                                     | Example                       |
| ------------ | ----------------------------------------------------------- | ----------------------------- |
| Text         | Free-form short strings                                     | "Author"                      |
| Number       | Numeric values                                              | "Pages"                       |
| Date         | A single date                                               | "Started", "Due"              |
| Select       | One value from a defined set                                | "Status: Draft / Live"        |
| Multi-select | Many values from a defined set                              | "Topics: Coding, Health"      |
| Checkbox     | Boolean                                                     | "Archived"                    |
| URL          | Web addresses, opened as links                              | "Website"                     |
| Status       | Workflow stage with color                                   | "Todo / In progress / Done"   |
| Relation     | Links to notes, tasks, events, canvases, or journal entries | "Related to: Project Kickoff" |
| Project      | Link to one or more projects                                | "Project: Website Redesign"   |

### Defining Properties

Open [Settings → Properties](/user-guide/settings#properties) to create, rename, recolor, or reorder property definitions and their options.

A property definition is reused across every note that adopts it — adding a `Topics` multi-select once means every note has access to the same vocabulary.

Option names are unique within a property. Adding an option whose name already exists keeps the existing one, including its color, rather than creating a second entry.

A status property you have not customized yet shows the built-in `Todo` / `In progress` / `Done` set. The first option you add to it saves that set alongside your new option, so what the picker shows and what the vault stores stay the same.

Property definitions sync across your devices. A `select` you define on the desktop reaches your
other desktop and your phone with its type and its option colors intact, so the same value shows
the same colored chip everywhere. A value that no longer matches any option — an option renamed on
another device before this note synced — still renders, in gray, rather than disappearing.

Every definition lives in `.memry/properties.md` inside the vault, whatever its type: text,
number, checkbox, URL, date, select, multi-select and status. A definition that an agent or the
desktop API creates or edits is in that file as soon as the call returns. A property that a note
introduces, such as `rating: 5` in a vault you opened from Obsidian, gets its type from the value
and lands in the file too, so it is still there after a restart. Entries the file already has are
left as they are.

A property's type is shared by every note that uses it, so `rating` on a book and `rating` on a film
are one property. When Memry first reads a vault whose notes disagree on a new property's type
(`rating: 5` in one note, `rating: good` in another), the property becomes Text, which fits both.
A type you chose yourself never changes this way. A value that does not match its property's type
stays exactly as written in the note and in the file, and
[Settings → Properties](/user-guide/settings#properties) marks the notes that hold one.
If one entry in the file is malformed, the others still load and the malformed entry is kept as
written. If the file cannot be read at all, Memry leaves it untouched until you fix it,
and refuses property definition changes with an error until then, so no edit is lost.
The file also keeps each definition's default value and color, so both survive a restart. Older
app versions read the file and ignore those two fields.
Saving a note that uses a property never clears that property's options, default or color, and
neither does a synced edit of that note from another device. Creating a definition with a name
that already exists keeps the fields the call leaves out, such as a date property's calendar
setting.

### A note's Status follows its tasks

Keeping a note's Status by hand falls out of date as its checklist moves. When a note has a status property named `Status` (in any case, which is the name the property picker gives a new one) and tasks written in its body, Memry writes the status those tasks imply into the property whenever one of them changes:

| Tasks in the note                                   | Status written         |
| --------------------------------------------------- | ---------------------- |
| All to do                                           | The to-do option       |
| All done                                            | The done option        |
| Any other mix, such as one in progress or some done | The in-progress option |

For example, a note with three tasks reads "In progress" once the first is checked off, and "Done" when the third is. Each state writes the default option of its group in your status definition, or the first option when none is marked default, so a custom `Queued` / `Doing` / `Shipped` set works too. Adding a Status property to a note that already has tasks fills it in straight away, instead of asking you to pick one.

The value is an ordinary property, so the folder view, filters, sorting, the CLI and agents all read the same value you see in the note. In the folder view, Select, Multi-select and Status values show as the same colored pills as in the note, and clicking one opens the same picker. You can also change it yourself. Your choice stays until a task in that note changes again, and then the tasks write over it. Renaming a task, or reordering it, does not count as a change.

A task counts by the status it is on: a done status is done, a status after the first one, such as In Progress, is in progress, and the first status is to do. A task you completed without moving its status, from the CLI or an agent for example, counts as done. A task moved back to In Progress counts as in progress even if it was done before.

Only tasks created from the note, whose line is in its body, count. A task you only linked to the note from its detail panel does not. Only a property named `Status` follows tasks, and only when its type is Status, so a property such as `Project status` stays yours to set.

### Adding a Property to a Note

In the property panel, click **Add property**. To create a new property, type a name and pick a type. Set the value inline.

To add a property that other notes already use, pick it under **Existing properties**. The list shows the five most used properties that the note does not have yet, with each property's type and how many notes use it. Typing a name filters the list. The property keeps its type, and select and status properties keep their options. When the typed name matches an existing property, the type list is disabled, because a name belongs to one property and that property already has a type.

For a `Date` property, clicking the value opens a calendar pop-up — pick a day, or type the date directly. Dates display in the format chosen at **Settings → General → Date Format**.

A date typed into the frontmatter by another editor is a `Date` property whether or not it is quoted: `due: 2026-10-07` and `due: '2026-10-07'` read the same. Older versions showed an unquoted date as text. The first open after the update corrects those notes without rewriting their files, including a property that an older version had defined as text because of such a date.

### Showing Dates on the Calendar

A `Date` property can surface its value on the [calendar](/user-guide/calendar). On a date property's row, click the calendar icon to turn on **Show on calendar** — the icon stays tinted while it's on, so you can see the state at a glance. The note then appears as an all-day chip on that date, and clicking the chip opens the note. The setting is vault-wide per property name and syncs across your devices.

### Relation Properties

A `Relation` property points to one or more notes, tasks, events, canvases, or journal entries. Each value renders as a chip showing the target's title and an icon for its kind. Clicking a chip opens its target — a journal chip opens the journal on that entry's date, and a canvas chip opens that canvas. Titles are resolved live, so renaming a target updates every chip pointing at it.

Events from every connected and subscribed calendar can be relation targets. An event card lists the notes that link to it; see [Notes for an Event](/user-guide/calendar#notes-for-an-event).

Use the relation picker to search and add targets, and to remove existing ones. A target that's been deleted still shows its chip, dimmed, so the reference isn't silently dropped.

Type a date, such as `2026-05-07`, `today` or `yesterday`, to pick that journal day. A day you have not written yet is offered as **Not written yet**, and its chip shows the date with a dashed underline. Clicking it opens the empty day, and once you write on that day the relation shows up in its backlinks.

Relation properties also feed the [Backlinks panel and Graph view](/user-guide/notes/wiki-links) on the note(s) they point to, alongside wiki links — so a relation and a `[[wiki link]]` to the same note both show up as connections.

### Project Property

A note or journal entry joins a project through its **`project` property**, not a menu. Choose **Add property → Project** to create the row; only one `project` property is allowed per note, so once it's added, that entry in the Add property list is disabled.

- **Value** — a list of project names, picked from a dropdown. Each choice shows the project's color and icon; archived projects still resolve to their real appearance there, they just don't appear in the picker for new links. A name that matches no project (a typo, or a project deleted on another device before this note synced) still renders, muted, rather than being silently dropped.
- **Remove** — click the `×` on a chip.
- **Storage** — the value lives in the note's **frontmatter** as a plain list of project names, so it's visible and editable in a plain markdown editor and travels with the file. memrynote writes it as a top-level property:

  ```yaml
  ---
  project:
    - Website Redesign
  ---
  ```

  Existing notes with a nested `properties:` block are migrated to top-level keys when the vault opens. If both locations contain a key, the top-level value wins. Frontmatter is the source of truth; the [project hub](/user-guide/projects#project-hub) reflects it, not the other way around.

- **Renaming or deleting a project** rewrites the `project` value in every linked note's frontmatter — a rename updates the name in place, a delete removes it from the list.
- Dragging a note or journal entry onto a project in the sidebar sets this same property.
- **Tasks written in the note follow it.** A task you create inside the note is filed in the note's project — see [Capturing Tasks](/user-guide/tasks/capturing#which-project-a-note-s-task-lands-in). When you give the note a project from this row and the note already holds tasks filed elsewhere, memrynote asks once whether to move them across; declining leaves them where they are.
- **In a [folder view](/user-guide/folder-view) column**, each project shows as a pill with the project's color and icon; clicking one opens that project's page, the way clicking a tag opens its tag page. The cell is read-only there — a `project` value is a list of project _names_, so editing it as free text in a table would point the note at a project that doesn't exist. Add, remove, and rename projects from the note's property row or the project itself.

::: tip First open after upgrading
Notes that were already linked to a project before this property existed get that link written into their frontmatter once, the first time you open the vault. That save adds the `project` property and leaves the note's `tags:` list as it is. Tags written inline in the note body stay in the body; they are not lifted into the `tags:` list. Nothing is removed, and the note body is untouched.
:::

Files and calendar events have no frontmatter, so they keep their own **Add to project** action instead of a property — see [Projects](/user-guide/projects#linking-notes-events-and-files).

## Tags With Fields

A tag can carry fields, a template, and a table of the notes that have it. Tagging a note
`#person` then gives it the Person fields. Tags with fields, the ready-made Person, Company,
Meeting and Book tags, relations, extends, templates, task fields and **Fill from note** are
covered in [Tags With Fields](/user-guide/notes/tags-with-fields).

## Tags vs Properties — When to Use Which

| Need                                        | Use                   |
| ------------------------------------------- | --------------------- |
| Quick free-form labels you don't pre-define | Tags                  |
| A controlled vocabulary across many notes   | Multi-select property |
| A single workflow state per note            | Status property       |
| A date or numeric value                     | Typed property        |

Tags are zero-cost and discoverable. Properties are structured and great for filtering [Folder View](/user-guide/folder-view).

## Filtering and Discovery

- **Sidebar tag list or tag hub** — click any tag to open its page
- **Folder view columns** — show any property as a sortable column
- **Search palette** — type `#tag` to filter results by tag

### Narrowing a tag page to several tags

A tag page starts on one tag. To see only the items that carry **every** tag you care
about, **Ctrl-click** (Windows, Linux) or **Cmd-click** (macOS) further tags in the sidebar
while that page is open. Each additional tag narrows the result; the page does not navigate
away, and a plain click still just opens the tag it was clicked on.

The tags currently narrowing the page are listed above the table. Remove one with the `x` on
its chip, or use **Clear all** to drop back to the single tag the page opened on. A tag also
matches its `/` children here — selecting `project` keeps items tagged `project/alpha` —
exactly as a single-tag page always has.

**Save search** names the current combination. Saved searches are stored with the vault, not
in one window, so they survive a restart; reopen one from the **Saved searches** menu on the
same bar to get the identical filter back. Existing vaults simply start with no saved
searches.

## Where Tags Show Up

- Tags row on each note
- Sidebar Tags section (grouped by category, with usage counts)
- The tag hub (organize categories) and each tag's own page (everything tagged with it)
- Wiki link autocomplete (`[[#tag]]`)
- Search (`#tag` filter)

## Storage

Tags and property values live in the data DB, alongside tag categories and each tag's
category/sort order. Tag indexes and link graphs are mirrored into the index DB for fast
lookups.

In the vault's markdown files, a note's frontmatter contains only your own properties (plus `tags` and `aliases`). MemryNote keeps its internal bookkeeping — the note id and created/modified dates — in the local database and never writes its own keys into your files; a note with no properties has no frontmatter block at all.

Frontmatter in your `.md` files is treated as yours: memrynote re-emits the original block byte-for-byte (comments, key order, and quoting included) unless you actually edit a property, tag, or alias in the app. Saving a note without changing anything writes nothing to disk at all. The one exception: when the block's closing `---` is the very end of the file, the first text written below it gets a line break after the `---`, so the block stays frontmatter.

When you or an agent do edit a property, tag, or alias, only the lines of that key change. Every other key keeps its line byte for byte, in its place, with its quoting, comments and line endings. A plain date such as `due: 2026-10-07` stays a plain date, also when you change it. A key you remove loses its lines, and a new key goes at the end of the block. The same holds for journal entries.

### A `#tag` in the body stays in the body

A tag written inline in a note's text is indexed like any other — it shows in the sidebar, in
search, and on the tag's own page — but **opening that note does not lift it into the
`tags:` frontmatter**. The file is left exactly as you wrote it, which matters if you keep
your tags in the body the way an Obsidian vault often does.

Adding or removing an inline tag while editing still updates the note's tags, as it always
has. Only _opening_ a note is now a read.

Body tags hold up across devices too. A note's tags sync as its `tags:` frontmatter, so a tag
that lives only in the body isn't part of what travels — each device reads it back out of the
note's own text instead, and a note edited elsewhere keeps its inline tags here rather than
dropping out of the sidebar and tag search until the vault is re-indexed. Nothing is written
into your frontmatter to make that work.

::: tip
Notes that already had a `tags:` block added by an earlier version keep it. An injected block
is indistinguishable from one you wrote yourself, so nothing tries to unpick it — delete the
block by hand if you would rather the tag lived only in the body.
:::

If a note's frontmatter isn't valid YAML — an unterminated quote, an unclosed list — the note is still indexed. Its text stays searchable and its links still show up in the graph; only its properties, tags, and aliases are unavailable until the YAML is fixed. The broken block is left on disk untouched, so you can repair it in memrynote or any other editor.
