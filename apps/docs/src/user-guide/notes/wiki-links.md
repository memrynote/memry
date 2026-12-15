# Wiki Links & Backlinks

Connect notes with `[[wiki links]]`. memrynote tracks links bidirectionally, so every note knows what points to it.

<!-- screenshot: wiki link autocomplete in the editor -->

## Creating a Link

Type `[[` and start typing the title. An autocomplete dropdown appears with matching notes.

- **Match found**: press <kbd>Enter</kbd> or click to insert a link to that note.
- **No match**: pressing <kbd>Enter</kbd> creates a new note with that title and links it.
- **Audio file found**: pick **Link** for a normal reference or **Embed** for an inline audio block.

The slash menu's **Link to note** item types the `[[` for you and opens the same dropdown.

Every row in that dropdown can be given a **display name**: type `|` after the title and
write the words you want in the sentence — `[[Continent#North America|North of America]]`.
Once both halves are settled the dropdown becomes a single **Display as** row that commits
it. The link still points at the note; only the visible text changes.

## Linking a Canvas

Canvases sit in the same dropdown as notes, below them, with the canvas icon. Pick one and
the link is written as `[[Sprint Board]]` — the canvas title, exactly the way a note link
carries a note title. Clicking it opens the canvas.

A canvas has no headings, so `#` does nothing for one: `[[Sprint Board#Ideas]]` opens the
board itself.

Notes are matched first. A note and a canvas that share a name both keep working — the link
opens the note, as it always has — so rename one of them if you need to reach the other.

From the sidebar, a canvas's row menu has **Copy link**, which puts `[[Sprint Board]]` on the
clipboard ready to paste into a note.

Untitled canvases are not offered: there is no title for the link to carry, so give the
canvas a name first.

## Linking Selected Text

Select a word or a sentence and press **Link to note** in the selection toolbar (next to the
external-link button). The selected text becomes the link's display name and the dropdown
opens for you to choose the target — any note, or a heading inside one by typing `#`. The
sentence reads exactly as it did before; the words are now a link.

Pick nothing and click away, and the text goes back to being ordinary text.

The link stores the target's **title** — `[[Meeting]]` in the file means "the note titled
Meeting", matched case-insensitively. Renaming the target therefore leaves existing links
pointing at the old title; see [Broken Links](#broken-links) for how such a link looks and
what clicking it does.

## Linking by Folder Path

A link can name a note by its place in the vault instead of its title. Obsidian writes links
this way when two notes share a name:

- `[[Projects/Roadmap]]` opens the note at `Projects/Roadmap.md`
- `[[Projects/Roadmap#Goals]]` opens it at its "Goals" heading
- `[[Projects/Roadmap#Goals|this year's goals]]` reads "this year's goals"

A path always starts at the vault root, never at the folder of the note you are writing in.
A leading `/` and a trailing `.md` are both accepted, and case does not matter. A path that
matches no file is looked up as a title, as before.

When two or more notes share a title, the `[[` dropdown shows each one's folder under its
title and writes the path, so the link opens the note you picked: `[[Projects/Roadmap]]`, or
`[[/Roadmap]]` for the one at the top of the vault. A note whose title is unique is still
written as `[[Roadmap]]`. Typing `#` after a path lists that note's headings.

Renaming a note to a title that a note in another folder already has keeps both notes as
they are and shows a message naming the other note's folder.

Moving a note to another folder, or renaming a folder, updates every path link that points
into it. Links written by title do not change, because the title stays the same.

::: warning Older versions
An older desktop or iPhone version reads a path link as a title, so it shows it as a broken
link. The file is not changed.
:::

## Other Names for a Note

A note can have other names, called aliases. A link to any of them opens the note. For
example, a note titled "Artificial Intelligence" with the aliases `AI` and `Yapay Zeka`
opens from `[[AI]]`, `[[Yapay Zeka]]`, and `[[Artificial Intelligence]]`.

### Adding and editing names

A note's other names show in a muted line under its title, such as "also AI · Yapay Zeka".
The line is hidden while the note has none.

- **Add a name.** Hover over the title area and choose **Add details → Add another name**, or choose **Add
  another name…** in the note's ⋯ menu. Type the name and press Enter. Journal days have
  the same item in their ⋯ menu.
- **Add more.** Hover over the line and choose the + button at its end.
- **Change or remove a name.** Click it in the line, edit it, and press Enter. Clear it and
  press Enter to remove it.
- In the input, Backspace on an empty field removes the last name, and Escape closes it
  without saving.

If the name you type already opens another note, a note under the input says so before
you save. A title always keeps its links, so `[[Machine learning]]` keeps opening the note
titled "Machine learning" even after you give another note that name. You can still save it.

### Names while you write

The `[[` menu searches titles and names together and shows one row per note. A row found
through a name shows the name in bold with the note's title under it. Picking it writes a
link with the name as its label, such as `[[Artificial Intelligence|AI]]`. When two notes
share a name, both rows show their folder.

When what you typed matches no title or name, the menu also offers **Add "…" as a name
of…**. Pick a note, and Memry gives it that name and writes the link.

Hovering a link that reached its note through a name shows the name and the title at the
top of the preview, such as "AI → Artificial Intelligence". Search finds a note by its
names too, and shows the name that matched beside the title.

### Names in the file

Names live in the note's frontmatter, under the same `aliases` key Obsidian uses. You can
edit them there too:

```yaml
---
aliases:
  - AI
  - Yapay Zeka
---
```

### How names resolve

- Links through an alias count in the backlinks panel and the graph, like links through the
  title.
- Case, spacing, and Unicode composition do not matter: `[[ai]]` and `[[AI]]` open the same
  note.
- A title always wins over an alias. If one note is titled "AI" and another has the alias
  `AI`, `[[AI]]` opens the note titled "AI".
- When two notes share an alias, every device opens the same one of them. A note always wins
  over a journal day with the same name.
- Journal days can have aliases too.
- Aliases sync to your other devices. A device that does not send aliases never clears the
  ones another device set.

Renaming a note does not change links that use one of its aliases.

::: warning Older versions
An older desktop version shows an alias link as a broken link and does not apply alias
changes from your other devices. The file is not changed.
:::

## Unlinked Mentions

Below the backlinks, **Unlinked mentions** lists notes that write this note's title or one of
its aliases as plain text, without linking to it. The section starts collapsed. Open it to
search the vault.

- A mention is a whole word or phrase, in any case: for a note titled "Plan", "the plan"
  counts and "planning" does not.
- A title or alias shorter than 3 characters is never matched.
- Text in code, in comments, inside a link, or in a URL is not a mention.
- A note that already links to this note shows under backlinks, not here.

Each mention shows the sentence around it and a **Link** button. Link turns that one mention
into a wiki link and keeps the text you wrote: "the roadmap" becomes
`the [[Project Plan|roadmap]]`. When the text already spells the title, the link is just
`[[Project Plan]]`. The note then moves to backlinks. A locked note cannot be changed this way.

Unlinked mentions are on desktop for now.

## Following a Link

Click any wiki link to open the target in a new tab — or in this tab, if you have turned "clicking a page opens a new tab" off in settings.

A click on the link itself always follows it, however long you hold the button down, and the link never flashes its markdown on the way. One consequence: a drag that begins on a link does not select text — begin it in the words beside the link instead. Placing the cursor beside a link is a separate gesture — see “Seeing a link’s markdown” below — and clicking on the link never does that instead of opening the note.

## Linking to a Heading

A link can name a heading inside its target, the way an Obsidian vault writes it:

- `[[Meeting#Decisions]]` — opens **Meeting** and scrolls to its "Decisions" heading
- `[[#Decisions]]` — stays in the note you're reading and scrolls to that heading
- `[[Meeting#Q3#Decisions]]` — a nested heading path; the last part names the heading
- `[[Meeting#Decisions|the outcome]]` — an alias works exactly as it does elsewhere

You don't have to remember the heading. Once the part before the `#` is a note's title
**exactly**, typing `#` swaps the dropdown for that note's headings, indented as an outline;
keep typing to filter them, and pick one to write the whole `[[Note#Heading]]` link. Delete
the `#` and the note list comes back. If the note has no headings, the dropdown says so —
memrynote will not add a heading to someone else's note.

**A heading picked this way labels itself with the heading.** `[[Continent#North America]]`
reads "North America" in the note rather than the whole `Continent#North America`; hovering
it still names the note it points at. The label is written into the link as an alias —
`[[Continent#North America|North America]]` — so the file says exactly what you see, and
Obsidian shows the same thing. Change the heading later and the label follows it; write your
own and yours is kept.

Links you wrote before this are left as they are. Open one (below) and pick its heading again
to give it a label.

Because an exact title is what switches modes, `[[Sprint #` still lists notes: `Sprint` is
not a note here, so nothing about `[[Sprint #4]]` changes. Block references (`#^`) are never
offered.

### Seeing a link's markdown

Put the cursor immediately before or after a link — by arrow key, or by clicking in the
text beside it rather than on the link itself — and that link shows its markdown for as long
as the cursor stays beside it:
`[[Continent#North America|North America]]`, exactly what the vault file holds. Move the
cursor away and it goes back to reading as a link.

This is display only. Nothing is written, so moving the cursor around a note never marks it
edited and never lands on the undo stack. To actually change the link, open it:

A link you have just written is the one exception. Picking a note from the `[[` dropdown
leaves the cursor against the new chip, and the link reads as a chip there rather than as
its markdown — you see what you made. Move the cursor away and back and the markdown shows
as it does beside any other link.

### Adding a heading to a link you already inserted

A finished link is a single chip, so there is nothing to type a `#` into. Press
<kbd>Backspace</kbd> (or <kbd>←</kbd>) right after one and it opens back up as its plain text
— `[[Meeting]]`, or `[[Meeting|the outcome]]` — with the cursor at the end of the title and
the `[[` `]]` dimmed. Type `#` and the heading dropdown appears, exactly as when writing the
link from scratch. Move the cursor out of the brackets, or click elsewhere, and it becomes a
chip again.

This is also where a link's display name is edited: type `|` and the words you want. If the
link already carried a label the heading picker wrote, the new one replaces it.

::: warning Backspace next to a link now opens it instead of deleting it
This applies to **every** wiki link, not only ones with a heading. To delete a link, press
<kbd>Backspace</kbd> a second time once it is plain text, or select it and delete. Removing
the `[[` or `]]` yourself is also allowed — that turns the link back into ordinary prose,
which is sometimes what you want.
:::

Heading matching ignores case and surrounding spaces, and the first heading with that text
wins — the link records the heading's text, not its level or its position. If the heading
has since been renamed or deleted, the note still opens, at the top.

A note whose title genuinely contains `#` still works: `[[Sprint #4]]` opens the note called
"Sprint #4" if there is one, and is only read as a heading link when there isn't.

Backlinks and the graph treat `[[Meeting#Decisions]]` as a link to **Meeting** — the heading
narrows where you land, not what the link points at.

### Where a link cannot be a chip

Search results, note and journal previews, the Home journal widget, and HTML or PDF export
are plain text, so a link is shown as its label rather than as a chip. The label is the
alias when the link has one, and the note's title otherwise: `[[Meeting#Decisions]]` reads
"Meeting" and `[[Meeting#Decisions|the outcome]]` reads "the outcome". The heading half is
dropped rather than shown, because a preview has no note to scroll.

One consequence is worth knowing: these previews cannot tell `Sprint #4` the title apart
from a heading link, so `[[Sprint #4]]` reads "Sprint" in a search snippet even though the
link itself still opens the note called "Sprint #4". Nothing in the file changes.

::: warning Block references are not supported
`[[Meeting#^block-id]]` opens **Meeting** at the top rather than jumping to the block.
memrynote does not assign persistent block ids, so there is nothing to scroll to.
:::

::: tip Journal entries
Journal entries use the same editor as notes, so heading links behave identically there:
`[[Meeting#Decisions]]` opens **Meeting** at that heading, `[[#Decisions]]` scrolls to a
heading inside the entry you are reading, and typing `#` after a note's exact title offers
that note's headings.
:::

## Showing a Link as a Row or Card

A link in a sentence is a small chip. A link that stands alone on its line can show more of
the note it points at, so a list of links reads like a list of notes instead of a list of
titles.

Right-click a link that is the only thing on its line and pick **Display…**. A panel opens
beside the menu:

- **None** keeps the chip. This is how every link starts.
- **Small** draws a bordered row with the note's icon and title.
- **Medium** draws a card with a larger icon, the title and more room for the preview.
- **Show preview** adds a few words from the note under its title. Memry uses the note's
  `description` property when it has one, and otherwise the opening of the note as plain text.
  Headings, lists and callouts show as words, and code blocks, images and embeds are left out.
- **Show cover** adds the note's cover image at the end of the row or card. The switch appears
  only for **Small** and **Medium**, and only when the linked note has a cover.

With **None**, **Show preview** puts the preview text after the chip on the same line.

A note's own emoji is drawn as it is. A note without one gets the document icon.

Clicking a row or card opens the note, the same as clicking a chip. A link inside a sentence
has no **Display…** row, because it stays a chip. A link with only spaces beside it still counts
as alone on its line.

### What the file holds

The link stays `[[Project Plan]]`. When you change a setting, Memry writes one line above it:

```markdown
<!-- link-card:{"size":"medium","cover":true,"preview":true} -->

[[Project Plan]]
```

A key you have not changed is left out, and a link left on **None** with both switches off
writes no line, so existing notes keep their exact bytes. The line is an HTML comment, so
Obsidian and other editors show the plain link and ignore it. The format is defined in section 12.7.4 of
`docs/protocol/12-note-body-format.md`.

::: warning Older versions
An older desktop or iPhone version shows the link as a chip and keeps the comment line.
The file is not changed, and the setting returns when you open it in a newer version.
:::

On iPhone, rows and cards are shown but cannot be changed yet. Edit the setting on desktop.

## Formatting a Link

Write the formatting around the link **in markdown** and it is kept, on screen and in the
vault file:

- `**[[Roadmap]]**` stays bold
- `*[[Roadmap|the plan]]*` keeps both the alias and the italics
- strikethrough, inline code, underline and text or highlight colour work the same way

Colour and underline have no markdown syntax, so they are written the way memrynote writes
every coloured run — as a `<span style="…">` around the link, which Obsidian renders too.

::: warning Formatting applied to an existing link chip is not saved
Selecting a link chip in the editor and pressing <kbd>⌘</kbd>+<kbd>B</kbd> styles it on
screen, but the change reaches neither the synced document nor the file — the same is true
of a link inserted through the `[[` autocomplete inside already-bold text. Formatting is
carried only when the markdown is written or pasted with the link already inside it, as
above. Tracked as a known gap.
:::

::: warning A link inside a formatted sentence stays plain text
When the formatting covers more than the link — `~~Cancelled: [[Meeting]]~~`, or
`**See [[Roadmap]] for details**` — the link is left as plain `[[…]]` text rather than
turned into a clickable chip. Splitting the formatted run around the link produces markdown
whose delimiters GFM reads as literal characters, so the file is left exactly as written
instead. Put the formatting on the link alone to get the chip.
:::

::: warning
Inline code combined with bold, italic or strikethrough on the same link is displayed and
written correctly, but reading the file back keeps only the code formatting. This is a
limitation of the markdown parser and applies to ordinary text the same way.
:::

## Image Embeds

A wiki link written with a leading `!` and pointing at an image embeds the picture instead
of linking to it. This is the syntax Obsidian vaults use, so notes written elsewhere render
their images without any conversion step:

- `![[photo.png]]` — looked up anywhere in the vault by filename, including a root `attachments/` folder
- `![[Images/photo.png]]` — a path relative to the vault root, to the note's own folder, or to your notes folder
- `![[photo.png|300x200]]` — the size hint is ignored; resize the image in the editor

Only real image files embed this way. `![[Some Note]]` and `![[report.pdf]]` stay as they
are, and a target that doesn't match any file in the vault is left untouched rather than
rendered as a broken image — so a typo stays visible and fixable.

::: tip
Editing a note that contains `![[photo.png]]` rewrites the embed to memrynote's standard
image syntax the next time the note is saved — `![photo.png](../Images/photo.png)`. The
picture and its position are unchanged; only the markup differs.

The rewritten link is **relative to the note**, so it keeps working after the note syncs to
your other devices, and the vault stays readable by Obsidian.
:::

## Links Written Outside memrynote

A `[[wiki link]]` typed into a note file by something other than memrynote — Obsidian, a
script, another editor, or a note arriving from one of your other devices — is a chip as
soon as you open the note. You do not have to edit the note to wake the links up, and
opening it does not change the file: a link is stored as `[[Target]]` either way.

This holds whether or not the note was the one on screen when the file changed. An edit
made to a note you had switched away from is picked up the same way, and the note shows it
the next time you open it.

Earlier builds could show such a page as plain, unclickable text until you typed into the
note or reopened it a few times. Opening the note is now enough.

## Opening Items From Other Apps

A `memry://` link opens one item in memrynote from anywhere on your computer: a launcher, a
script, a bookmark, or a terminal (`open "memry://note/<id>"` on macOS). memrynote comes to
the front and opens the item in a tab, the same way clicking the link inside the app does.
If memrynote is not running, the link starts it and opens the item once the window is ready.

| Link                                            | Opens                                                    |
| ----------------------------------------------- | -------------------------------------------------------- |
| `memry://note/<id>`                             | The note                                                 |
| `memry://task/<id>`                             | The task's details, beside the Tasks page                |
| `memry://canvas/<id>`                           | The canvas                                               |
| `memry://journal/<YYYY-MM-DD>`                  | The journal for that day                                 |
| `memry://calendar/event/<id>?date=<YYYY-MM-DD>` | The Calendar, on that day, with the event's details open |

The `<id>` is the item's id, which the [command line](/user-guide/cli-reference) prints.

Some things to know:

- A journal date must be a real day written as `YYYY-MM-DD`. Opening a day only shows it:
  memrynote writes no journal file until you type in it.
- A calendar link needs its `date`. Without a valid one, memrynote comes to the front and
  opens nothing.
- An id that does not exist shows what the app shows for a deleted item: a canvas says it
  could not be found, and a note opens as a crossed-out tab with an empty page.
- With no vault open, memrynote comes to the front and opens nothing.
- A link can carry a `label=` with a title. A link from another app could say anything, so
  memrynote ignores that label and shows the item's own title.
- A link only opens an item. It never creates, changes or deletes anything.

## Link Syntax in Code

Link syntax written inside inline code, a fenced code block or an indented code block (lines
indented four spaces or one tab, after a blank line) is text, not a link. An indented line
that continues a paragraph, a list item or a footnote is not code, so its links count. A note
that documents the syntax, such as `` `[[Example]]` `` or a code block of sample markdown,
adds no backlink, no outgoing link and no graph node for it. This holds for files saved with
Windows line endings too. A PDF or HTML export prints it as written, brackets included.

A link inside a comment still counts. See [Hidden Links](#hidden-links).

Earlier builds counted link syntax in code as real links, which left unresolved nodes on the
graph. The first time a vault opens after the update, memrynote refreshes the links of the
notes that have link syntax inside code, once, in the background. The note files are not
changed.

## Hidden Links

Three linked note titles in one paragraph read as random words to anyone outside memrynote.
To link a note without showing the link, put the link in a comment. Two forms are
supported:

- An HTML comment: `<!-- [[Topic]] -->`, on its own line, inside a sentence, or across
  several lines.
- An Obsidian-style comment: `%% [[Topic]] %%`, inline, or as a block with `%%` on the lines
  before and after it.

A link in either comment works like a visible one. It shows in the target's backlinks, in
the note's outgoing links and on the graph.

Neither comment appears in a PDF or HTML export, and the links inside them are left out as
well. Comment syntax written inside inline code or a code block is text, so it stays in the
export as code, unless a comment opened earlier on the same line (see below). The editor
reads it the same way: comment syntax in inline code that runs onto the next line, such as
`` `%% a `` followed by `` b %%` `` on the line below, shows as code, not as a comment marker.

Both forms are kept when you edit the note in memrynote and when memrynote rewrites the file,
byte for byte. A comment inside bold, italic or strikethrough text, such as
`**a <!-- [[Topic]] --> b**`, stays inside it. In the editor both forms show as a small muted marker, `<!---->` for an HTML
comment and `%%%%` for a `%%` comment, never as their text. A note's preview and the snippets
in the Backlinks panel leave comments out as well, so a backlink that comes from a hidden link
lists its note with no snippet.

Copying text that holds a comment and pasting it into another app leaves the comment out. Copy
from the block menu also puts the note's markdown on the clipboard, so a plain text paste from
there shows the comment as written. A paste into another note keeps the comment.

Text between two `%%` in prose is a comment, even across paragraphs, so `A 50%% sale` and a
later `B 20%% tax` hide everything between them. A `%%` in a code block, or in inline code on
a later line, never closes a comment, so `50%% off` above a batch file's `%%i` hides nothing.
A `%%` with no partner is plain text.

An HTML comment that opens after other text on its line, such as `a <!--`, or on the line
where an earlier comment closes, such as `--> <!--`, ends before a code block that starts below it. If its `-->` is inside that code block, the `<!--` is plain text
and the code block stays code. An HTML comment that starts its line runs to the first `-->`,
code blocks included, also when it starts a list item or a quote line (`- <!--`, `> <!--`). Another `<!--` after that `-->` on the same line, as in
`<!-- a --> <!-- b`, is plain text unless it also closes on that line. A PDF or HTML export
prints that `<!-- b` and the text below it. A `<!--` with no `-->` anywhere below it is
printed the same way in a PDF or HTML export, so the rest of the note still shows there. In the
editor, when such a `<!--` starts its line, it shows as the comment marker and the text after it
stays visible and editable. The file keeps the `<!--` as written.

On the line where a `%%` comment opens, the next `%%` closes it, even inside inline code. In
``Sale 50%% off, format `%%d` [[X]]`` the comment runs from `50%%` to the `%%` in `` `%%d` ``,
so the export reads ``Sale 50d` [[X]]``, with a stray backtick. Write `50%` instead of `50%%`, or put the first `%%` in inline code too.

In a table row, a comment ends inside its own cell. A `%%` or `<!--` whose partner sits past the
next `|` is plain text, so `| 50%% | 20%% |` keeps both cells. A `|` inside `[[Topic|alias]]` does
not end the cell, so `| %% [[Topic|alias]] %% |` is still one comment. The note's snippet in tab
hover cards and note lists keeps those cells too.

### Footnotes

A footnote is another way to cite a note without a link in the sentence. Write a reference
such as `[^1]` or `[^source]` in the text, and its definition on its own line, usually at the
end of the note:

```markdown
The figure comes from last year's review[^source].

[^source]: See [[Annual Review]], page 4.
```

The file keeps both lines exactly as written, so other Markdown apps and older memrynote
versions read the same text. In the editor a reference shows as a small superscript number.
Hover it to read the definition, and move the cursor into it to edit the raw `[^label]`. A
definition line stays where you wrote it, in a muted style. Notes are numbered in the order
they are first referenced, whatever their labels. A reference with no definition stays plain
text.

A link inside a definition works like any other link: it shows in the target's backlinks and
on the graph.

A PDF or HTML export prints each reference as a numbered superscript and lists the notes under
**Notes** at the end, each with a link back to its reference. The definition lines are not
printed where they stand, and a definition nothing references is left out.

Inline footnotes such as `^[text]` are not supported and stay plain text.

## People and Things in Links

When a note has a [tag with fields](/user-guide/notes/tags-with-fields) such as `#person`
or `#company` in its tags row, it is drawn as one of those things wherever it appears:

- A link to it shows the tag's colour and icon, or the person's initials, in front of the
  title. The file still holds a plain `[[Title]]` link.
- Its tab, its row in the sidebar, its search result and its title use the same icon.
  A note's own icon always wins.
- Hovering the link shows who or what it is: the first filled fields, when you last met
  for a person in meetings, open tasks that point at it, and how many notes mention it.

### Finding and creating them with @

Type `@` and a name. Matches are grouped by their tag, with a second line taken from
their first filled fields, above plain notes and canvases. A date phrase such as
`@friday` still puts the date first.

**Create** is always the last row. It asks what the new note is: the tag you used last
comes first, then the other tags with fields, then ready-made tags you have not added
yet (picking one adds it), then **Plain note**. Memry creates the note with that tag
and its template, links it where you typed, and does not open it. A small card offers
the first two fields: <kbd>Tab</kbd> moves between them, <kbd>Enter</kbd> saves, and
<kbd>Esc</kbd> keeps the note with empty fields.

### Linked here

On a note that is one of these things, **Linked here** replaces **Backlinks**. It lists
the notes whose relation fields point at it (for example meetings whose Attendees
include this person), tasks whose fields point at it, and notes that mention it, each
with the newest two and a count. Clicking a relation or task count opens the tag's
table filtered to this note; clicking the mentions count shows them all.

### An inline tag with fields

A `#company` typed in the text of a note stays a label. Clicking it offers
**Make this note a Company**, which adds the tag to the note's tags row, plus
**Open #company** and **Remove tag from text**.

## Backlinks Panel

The collapsible **Backlinks** section at the bottom of every note lists every other note that links to it — including notes that point to it through a `[[wiki link]]` or through a
[Relation property](/user-guide/notes/properties-tags#relation-properties), and notes
connected to it by an arrow on a [canvas](/user-guide/canvas/cards-and-links#connecting-cards).
A canvas entry says **Connected on** and the canvas name, and has no text snippet.

<!-- screenshot: backlinks section under a note -->

Each entry shows:

- The source note's title
- A snippet of the surrounding text from the note's body, never its frontmatter (for a relation, the property name and value instead). The snippet is plain text, like a note preview: colours, underline, bold and other formatting marks are left out, other links show their names, and only the link to this note keeps its `[[...]]` form so you can spot it
- A timestamp
- A click target to open the source note

### Filtering backlinks and mentions

**Backlinks** and **Unlinked mentions** each have a filter menu in their header, set to
**All** by default. Pick **Notes** to keep only regular notes, **Journal** to keep only
journal days, or a tag such as `#work` to keep only notes that carry that tag. The menu
lists the tags of the notes in that section. The count in the header follows the filter.

For example, on a note called **Project X**, choose **Journal** to see the days you
wrote about it, or `#meeting` to see only your meeting notes that link to it.

The menu is hidden while it would not change the list: every source is the same kind and
none has a tag. The filter is not saved. Tasks
linked to the note keep their own section and are not part of this filter.

## Outgoing Links

Below **Backlinks**, a collapsible **Outgoing links** section lists every note this note
links to, in alphabetical order. It shows each `[[wiki link]]` once, however many times the
note repeats it. Journal entries show the same section.

Clicking an entry does exactly what clicking the link in the editor does. It opens the
note, file, or canvas. A link whose target does not exist is not left out. It shows with
a dashed underline and **Not created yet**, and clicking it offers to create the note, the
same as a [broken link](#broken-links). Deleting a note turns links to it into
**Not created yet** entries, and recreating a note with that title makes them live again.

An arrow drawn from this note's card to another note's card on a canvas is listed here
too, marked **Connected on** and the canvas name.

The list is read-only. To change what a note links to, edit the links in the note itself,
or the arrows on the canvas.

## Graph View

The sidebar **Graph** entry opens a force-directed map of your notes and the links between them. Useful for finding orphan notes or unexpectedly large clusters.

- Nodes are notes; edges are wiki links and [relation properties](/user-guide/notes/properties-tags#relation-properties) (drawn thinner, to tell them apart from wiki links).
- Arrows between cards on a [canvas](/user-guide/canvas/cards-and-links#connecting-cards) are edges too, drawn in their own colour. Turn them off with **Canvas connections** under the gear icon → **Filters**.
- Click a node to open the note in a tab.
- Hover to highlight neighbors.
- Drag a node to pull it around — linked notes follow it, and the graph settles again when you let go.
- A node you drag stays where you drop it. Pinned nodes carry a thin ring; right-click one → **Unpin** to let it drift back into the layout.

### Editing From the Graph

You can connect notes without leaving the graph:

- **Link by dragging.** Hold <kbd>Alt</kbd> (<kbd>Option</kbd> on macOS) and drag from one
  note onto another. A dashed line follows the pointer; releasing over a note adds that note
  to the first note's `related` [relation property](/user-guide/notes/properties-tags#relation-properties),
  and the edge appears right away. The note body is not touched. `related` is created the
  first time you use it. If the note already has a `related` property holding something other
  than note links, nothing is written and a message says so.
- **Right-click a note** for **Link to…** (search the notes in the graph and pick one) and
  **Add tag…** (pick a tag already in use, or type a new one). A new tag recolours and
  refilters the graph like any other tag change.
- **Remove a relation link** from the same menu: every relation edge on the note, in either
  direction, is listed as **Remove link to …**. Removing one takes that note out of every
  relation property on the linking note. Wiki links are not listed, since they live in the
  note text; open the note to change them.

Each edit shows a short message with **Undo**. Undo reverses only that edit and keeps
anything you changed in the note since.

These edits work between notes only. Journal entries, tasks, projects, tag nodes, and
not-yet-created notes cannot be edited from the graph; to link a note to a journal entry or
a task, use the relation property in the note's properties panel. The local graph panel
inside a note is view-only.

The layout is a live simulation: it arranges itself when the view opens, comes to rest on
its own, and wakes up again whenever you drag something. Where everything came to rest,
pins included, is saved, so the graph reopens the way you left it, including after a restart.
To start over, open the gear icon → **Display** → **Re-layout**. That releases every pin and
lets the graph settle into a fresh arrangement.

Saved layouts stay on the device and do not sync. Rebuilding the search index also clears
them, and the graph then starts from a fresh arrangement again.

Edits made while the graph is open are folded into the arrangement you are looking at. A
new note or link appears beside what it links to, and the neighbours shift to make room.
Pinned nodes stay put, nothing else moves, and the graph does not rebuild itself from
scratch on every save. Notes added while the graph was closed are placed the same way the
next time you open it.

Turn the motion off with **Live motion** under the gear icon → **Display** if you prefer a
still graph — the same forces then run once and stop, which is also the lighter option on
very large vaults.

**Show Labels**, in the same **Display** section, keeps note names on the map. It is off by
default, and names then appear only on hover. With it on, most names show at the default zoom
and every name shows once you zoom in; where names would overlap, the graph shows one per
area and fills in the rest as you zoom closer.

### Filters and saved views

The gear icon's **Filters** section hides entity types, orphans, or everything outside a
search. Right-click a node → **Focus on this node** to show only its neighbourhood. The
graph tab remembers all of it: switching tabs, restarting Memry, or closing the graph and
opening it again brings back the same filters. A graph tab opened from scratch starts from
whatever the last graph tab showed.

The menu at the top of the gear panel saves the current arrangement as a named **view** —
filters, colouring, and collapsed categories together. Pick a view to switch to it.
When you change something after picking one, the menu marks it **Edited** and offers
**Update** to overwrite it; the trash icon deletes a view. Saved views stay on the device
they were made on and do not sync. Node positions and pins are not part of a view: every
view shares the one saved arrangement.

### Tag categories

The **Tag categories** section uses the categories from the
[tag hub](/user-guide/notes/properties-tags#tag-categories):

- **Color by category** colours each note by the category of its tags, with a legend next to
  each category. A note whose tags fall in several categories takes the first one in the
  hub's order; notes without a categorised tag are grey.
- The collapse button next to a category folds every note carrying one of its tags into a
  single node, sized by how many it holds and labelled with the count. Links from those
  notes to the rest of the graph are merged onto that node. Click the node (or right-click
  → **Expand**) to open it again; its notes return to where they were, and pinned notes keep
  their pin, including after a restart while collapsed. Right-clicking any note in a
  category also offers **Collapse**.

### Local graph

The local graph panel under a note follows the note the page shows. The pin button keeps it
on the current note instead, so it stays put while you move through linked notes in the same
tab; the panel then names the note it is pinned to. Click the pin again to follow the open
note.

The graph draws with WebGL, which the system webview provides, usually on the graphics card.
When the graphics process crashes, or the window never paints, Memry records it, and the next
launch of the same version renders without hardware acceleration:

- **Windows**: the WebView2 webview starts with `--disable-gpu`.
- **Linux**: WebKitGTK starts with compositing and its DMA-BUF renderer turned off.
- **macOS**: nothing changes. The system webview has no such switch, so Memry never turns off
  acceleration there.

An update tries hardware acceleration again. Memry does not turn on a separate software WebGL
renderer, so on a device without GPU WebGL (a remote desktop session, a virtual machine, a
blocklisted graphics driver, or a launch without hardware acceleration) the graph may not be
available.

If the webview has no WebGL, Memry shows a safe fallback instead of opening the graph. Your notes remain available, and **Close** removes the graph tab so it will not be
restored on the next launch.

## Renaming a Linked Note

Renaming a note updates every wiki link that points at it, across the whole vault: each
inbound `[[Old Title]]` becomes `[[New Title]]` in the source note itself, so the link
keeps opening the same note and backlinks, mention counts, and the graph carry on
unchanged. This covers every link form — `[[Old Title#Heading]]` keeps its heading,
`[[Old Title|label]]` keeps its label (the visible text you chose never changes) — and it
applies to attached files too: rename a PDF inside Memry and notes linking to it by name
follow along. A link written as a path, `[[Projects/Old Title]]`, becomes
`[[Projects/New Title]]`.

The rewrite is an ordinary edit to each source note, so it appears in open editors right
away and syncs to your other devices like any other change. Links written in another app
before the rename (or renames done outside Memry, in Finder or Explorer) are not covered —
those show up as broken links below.

## Broken Links

A wiki link whose target does not exist — a typo, a note renamed outside Memry, or a
deleted one — is
shown with a **dashed underline and a muted tint** instead of the usual link colour, in
both the note editor and the journal. Hovering it shows a small card reading
**"Not found — click to create"** instead of the usual preview.

Clicking a broken link asks before doing anything: a dialog offers to **create** a note
with that title, or **cancel** and leave everything as it was. (Earlier builds created the
note silently, which could mint an unwanted duplicate when the link was merely stale.)
Confirming creates the note in your default folder and opens it — exactly what the old
one-click behaviour did.

The styling stays current without a reload: creating, renaming, or deleting a note — on
this device or another — restyles the links in every open editor. Recreating a note with a
broken link's title makes that link live again, because links match by title.

A link to a date, such as `[[2026-05-08]]`, is a journal day rather than a missing note. It
looks the same until the day is written, but hovering it says the day is not written yet and
clicking it opens that day in the Journal. See
[Wiki Linking from Today](/user-guide/journal/daily-entries#wiki-linking-from-today).

Only the note half is checked: `[[Meeting#Decisions]]` is broken when there is no note
titled "Meeting", not when the heading is missing — a link to a renamed or deleted heading
still opens the note at the top, as before.

## Practical Patterns

- **Index notes** — a note titled "Inbox" or "Daily" that links to many others. Backlinks make navigation trivial.
- **Tag-as-link** — type `[[topic]]` once at the bottom of any note. Click it later to see everything that mentions the topic.
- **MOCs (Maps of Content)** — short curated notes that link out to a topic's key references.

## Power Tip

Wiki link autocomplete matches note titles, including audio and other attached files. It
does not search tags — `[[#topic]]` is a heading link, not a tag search. Tags are tracked
separately; see [Properties & Tags](/user-guide/notes/properties-tags).
