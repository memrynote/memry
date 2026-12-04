# Keyboard Shortcuts

Default shortcuts. Navigation, tab, split-view (except the <kbd>⌘</kbd>+<kbd>K</kbd> chords), zoom, sidebar and help shortcuts are rebindable in [Settings → Keyboard Shortcuts](/user-guide/settings#keyboard-shortcuts); Editor formatting keys belong to the note editor and are listed there read-only.

> macOS uses <kbd>⌘</kbd>; Windows / Linux use <kbd>Ctrl</kbd> for the same action. <kbd>Ctrl</kbd>+<kbd>Tab</kbd> always uses <kbd>Ctrl</kbd> on every platform.

> Navigation, tab, split-view, vault and zoom shortcuts work while the cursor is in the note editor or a text field, too — they never type anything there. The exceptions are <kbd>⌘</kbd>+<kbd>B</kbd>, which is Bold inside a note, and the <kbd>⌘</kbd>+<kbd>K</kbd> chords, since <kbd>⌘</kbd>+<kbd>K</kbd> opens search. A shortcut you rebind to a key without <kbd>⌘</kbd> / <kbd>Ctrl</kbd> stays out of text fields so it cannot eat what you type.

## Navigation

<kbd>⌘</kbd>+<kbd>K</kbd> finds your notes, tasks and inbox items ([Search](/user-guide/search)). <kbd>⌘</kbd>+<kbd>P</kbd> runs commands such as New note, Open Settings or Toggle Sidebar by name ([Command Palette](/user-guide/command-palette)).

| Action                   | Shortcut                                              |
| ------------------------ | ----------------------------------------------------- |
| New note                 | <kbd>⌘</kbd>+<kbd>N</kbd>                             |
| Today's journal          | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>T</kbd>                |
| Go to sidebar section    | <kbd>⌘</kbd>+<kbd>1</kbd> … <kbd>⌘</kbd>+<kbd>6</kbd> |
| Open search              | <kbd>⌘</kbd>+<kbd>K</kbd>                             |
| Open the command palette | <kbd>⌘</kbd>+<kbd>P</kbd>                             |
| Open settings            | <kbd>⌘</kbd>+<kbd>,</kbd>                             |
| Switch vault             | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>O</kbd>                |
| Next / previous vault    | <kbd>⌘</kbd>+<kbd>⌃</kbd>+<kbd>→</kbd> / <kbd>←</kbd> |

> **Switch vault** opens the vault switcher at the top of the sidebar panel from anywhere — if the sidebar is hidden it slides open for the duration, and <kbd>Esc</kbd> closes the switcher and puts the sidebar back without changing vaults. It opens on the vault you are in: <kbd>↓</kbd> and <kbd>↑</kbd> move through the list (wrapping at either end) and <kbd>Enter</kbd> switches to the highlighted vault, so a switch never needs the mouse. It works from anywhere, including while you are typing in a field or in the note editor.

> **Today's journal** opens the Journal on today's entry, from anywhere in the app (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> on Windows, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> on Linux, where Ubuntu and other GNOME desktops open a terminal on <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd>). <kbd>⌘</kbd>+<kbd>T</kbd> stays **New tab**.

> **Next / previous vault** moves the sidebar to the neighbouring vault with the same slide as a trackpad swipe (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+arrow on Windows and Linux). The arrows follow the page layout, so in right-to-left languages the next vault is to the left. See [Switching vaults](/guide/tour#switching-vaults).

> Hold <kbd>⌘</kbd> (<kbd>Ctrl</kbd> on Windows / Linux) to reveal the section numbers on the sidebar icons, then press the number to jump — <kbd>⌘</kbd>+<kbd>1</kbd> opens Home, <kbd>⌘</kbd>+<kbd>2</kbd> Inbox, and so on. Numbers follow the sidebar's visible top-to-bottom order (Home is always 1), so they shift if you hide a section. This shortcut works everywhere, including inside the editor, and is fixed rather than rebindable. Inside a dialog it leaves the number to the dialog: in search, <kbd>⌘</kbd>+<kbd>1</kbd> … <kbd>⌘</kbd>+<kbd>4</kbd> pick a type instead (see [Search](/user-guide/search#filters)).

## Tabs

| Action            | Shortcut                                    |
| ----------------- | ------------------------------------------- |
| New tab           | <kbd>⌘</kbd>+<kbd>T</kbd>                   |
| Close tab         | <kbd>⌘</kbd>+<kbd>W</kbd>                   |
| Close all tabs    | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>W</kbd>      |
| Reopen closed tab | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd>      |
| Next tab          | <kbd>Ctrl</kbd>+<kbd>Tab</kbd>              |
| Previous tab      | <kbd>Ctrl</kbd>+<kbd>⇧</kbd>+<kbd>Tab</kbd> |
| Pin / unpin tab   | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>P</kbd>      |
| Duplicate tab     | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>D</kbd>      |

> **Duplicate tab** opens a second tab on the same note or page.

> **Reopen closed tab** brings back the most recently closed tab at its original position and focus. Press it repeatedly to walk back through closed tabs, most recent first — it also recovers tabs closed in bulk by **Close all tabs**. The history is kept for the current session only.

## Split View

Some commands use a chord — press <kbd>⌘</kbd>+<kbd>K</kbd>, release, then press the next key.

| Action               | Shortcut                                                  |
| -------------------- | --------------------------------------------------------- |
| Split right          | <kbd>⌘</kbd>+<kbd>\\</kbd>                                |
| Split down           | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>\\</kbd>                   |
| Close split pane     | <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>W</kbd>                    |
| Focus right pane     | <kbd>⌘</kbd>+<kbd>K</kbd>, then <kbd>⌘</kbd>+<kbd>→</kbd> |
| Focus left pane      | <kbd>⌘</kbd>+<kbd>K</kbd>, then <kbd>⌘</kbd>+<kbd>←</kbd> |
| Focus pane above     | <kbd>⌘</kbd>+<kbd>K</kbd>, then <kbd>⌘</kbd>+<kbd>↑</kbd> |
| Focus pane below     | <kbd>⌘</kbd>+<kbd>K</kbd>, then <kbd>⌘</kbd>+<kbd>↓</kbd> |
| Toggle maximize pane | <kbd>⌘</kbd>+<kbd>K</kbd>, then <kbd>M</kbd>              |
| Reset split ratios   | <kbd>⌘</kbd>+<kbd>K</kbd>, then <kbd>=</kbd>              |

A chord indicator briefly flashes when the prefix is active.

## Editor

| Action           | Shortcut                               |
| ---------------- | -------------------------------------- |
| Undo             | <kbd>⌘</kbd>+<kbd>Z</kbd>              |
| Redo             | <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>Z</kbd> |
| Bold             | <kbd>⌘</kbd>+<kbd>B</kbd>              |
| Italic           | <kbd>⌘</kbd>+<kbd>I</kbd>              |
| Underline        | <kbd>⌘</kbd>+<kbd>U</kbd>              |
| Strikethrough    | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>S</kbd> |
| Inline code      | <kbd>⌘</kbd>+<kbd>E</kbd>              |
| Insert wiki link | Type `[[`                              |
| Open block menu  | Type `/`                               |
| Indent block     | <kbd>Tab</kbd>                         |
| Outdent block    | <kbd>⇧</kbd>+<kbd>Tab</kbd>            |
| Find in page     | <kbd>⌘</kbd>+<kbd>F</kbd>              |

<kbd>Tab</kbd> and <kbd>⇧</kbd>+<kbd>Tab</kbd> act on every block in the selection, not only the one holding the cursor.

With the cursor inside a table cell:

| Action                 | Shortcut                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Next / previous cell   | <kbd>Tab</kbd> / <kbd>⇧</kbd>+<kbd>Tab</kbd>                                             |
| Row and column actions | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>Enter</kbd>, <kbd>⇧</kbd>+<kbd>F10</kbd>, or Context Menu |

The menu holds Delete row, Add row above / below, Delete column and Add column
left / right, is named after the cell it acts on, and returns the cursor to that
cell on <kbd>Esc</kbd>. See
[Editing notes](./notes/editing.md#row-and-column-actions-from-the-keyboard).

## View

| Action                         | Shortcut                                               |
| ------------------------------ | ------------------------------------------------------ |
| Toggle sidebar                 | <kbd>⌘</kbd>+<kbd>B</kbd>                              |
| Toggle day panel               | <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>B</kbd>                 |
| Show keyboard shortcuts dialog | <kbd>⌘</kbd>+<kbd>/</kbd> or <kbd>?</kbd>              |
| Zoom in                        | <kbd>⌘</kbd>+<kbd>=</kbd> or <kbd>⌘</kbd>+<kbd>+</kbd> |
| Zoom out                       | <kbd>⌘</kbd>+<kbd>-</kbd>                              |
| Actual size                    | <kbd>⌘</kbd>+<kbd>0</kbd>                              |

> <kbd>⌘</kbd>+<kbd>B</kbd> is shared on purpose: with the caret in a note it bolds
> the selection and nothing else, and everywhere else it toggles the sidebar. Rebind
> **Toggle Sidebar** if you would rather keep the two apart.

Memry remembers whether the sidebar is open. Close it and it stays closed when you
switch vaults and when you next start the app, until you open it again.

The same shortcut reference opens from **Help → Keyboard Shortcuts** in the menu bar.
It lists every command that has a keyboard shortcut under Navigation, Tabs, Editor and
View, the same groups as Settings → Keyboard Shortcuts, so a new command appears in both
at once. Fixed shortcuts that belong to one page, such as the Inbox, Journal and Tasks
keys and the <kbd>⌘</kbd>+<kbd>K</kbd> chords, follow in sections of their own. The
dialog shows your own bindings once you have rebound any.

## Help

| Action                    | Shortcut      |
| ------------------------- | ------------- |
| Open documentation online | <kbd>F1</kbd> |

<kbd>F1</kbd> opens [docs.memrynote.com](https://docs.memrynote.com) in your browser —
the same page you reach from **Help → Documentation** in the menu bar. It works
everywhere, including inside the editor. This is a fixed menu shortcut and isn't
rebindable.

## Inbox

When the inbox or a card has focus:

| Action          | Shortcut                                  |
| --------------- | ----------------------------------------- |
| Refresh         | <kbd>R</kbd>                              |
| Open source URL | <kbd>O</kbd>                              |
| Archive         | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |

## Notes Tree

When a row in the sidebar **Collections** tree has focus — click one, or open a
row's context menu and dismiss it. The arrow keys then move between rows instead
of scrolling the sidebar.

| Action                              | Shortcut                                  |
| ----------------------------------- | ----------------------------------------- |
| Next / previous row                 | <kbd>↓</kbd> / <kbd>↑</kbd>               |
| Open a folder, then step inside it  | <kbd>→</kbd>                              |
| Close a folder, or go to its parent | <kbd>←</kbd>                              |
| Delete selected (asks first)        | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |
| Open / close a folder and all below | <kbd>⌥</kbd>+click the folder             |

<kbd>↓</kbd> and <kbd>↑</kbd> walk every visible row in order, in and out of open
folders, and stop at the ends rather than wrapping. <kbd>→</kbd> opens a closed
folder; press it again to move onto the first item inside. <kbd>←</kbd> closes an
open folder, and on anything already closed — a note, or a folder you just shut —
it jumps out to the parent folder. Moving onto a note opens it, the same as
clicking it.

While a row is renaming, the arrow keys move the text cursor instead.

## Canvases

When a row in the sidebar **Canvases** tree has focus. Tab reaches the rows and
their **⋯** menus; there is no arrow-key tree navigation.

| Action               | Shortcut                                  |
| -------------------- | ----------------------------------------- |
| Rename               | <kbd>F2</kbd>                             |
| Delete (asks first)  | <kbd>Delete</kbd> or <kbd>Backspace</kbd> |
| Clear the filter box | <kbd>Esc</kbd>                            |

<kbd>F2</kbd> turns the row itself into a text field rather than opening a
dialog: <kbd>Enter</kbd> commits the name, <kbd>Esc</kbd> abandons it, and
clicking away commits it too.

Moving a canvas or folder has no shortcut — use **Move to folder** in the row
menu. See [Organizing Canvases](/user-guide/canvas/organizing).

## Hint Mode

Hint mode overlays letter badges on interactive elements so you can act without the mouse.

| Action             | Shortcut                                  |
| ------------------ | ----------------------------------------- |
| Activate hint mode | <kbd>F</kbd> or <kbd>⌥</kbd>+<kbd>F</kbd> |
| Pick a target      | Type the letters shown                    |
| Undo a keystroke   | <kbd>Backspace</kbd>                      |
| Exit               | <kbd>Esc</kbd>                            |

Badges are mnemonics built from each target's own name — its accessibility label,
its visible text, or its tooltip, in that order. A target whose first letter is
unique on screen gets that single letter (**Inbox** → `I`). When several targets
share a first letter they get two characters: the shared letter plus the next
distinct letter from that target's own text (**Tags** → `TA`, **Tasks** → `TS`).
Anything with no usable letter to start from — an icon-only button, or a name that
doesn't begin with A–Z — falls back to a sequential two-letter code (`AA`, `AB`,
…), and those codes never reuse a letter that is already a badge on its own.

Typing is case-insensitive and matches from the start of a badge. Each keystroke
narrows the badges in place, keys that match nothing are ignored, and
<kbd>Backspace</kbd> takes back the last character you typed. The moment what
you've typed is a complete badge, that element is clicked and focused and hint
mode exits. Only the badge overlay repaints as you type, so hint mode stays
responsive on screens with a lot of targets.

## Tasks in Notes

When a task in a note is selected — click its row's empty space, or press
<kbd>Esc</kbd> in its title — single keys open its property pickers: <kbd>S</kbd>
status, <kbd>P</kbd> priority, <kbd>⇧</kbd>+<kbd>P</kbd> project, <kbd>D</kbd> due
date, <kbd>⇧</kbd>+<kbd>D</kbd> start date, <kbd>R</kbd> repeat, <kbd>H</kbd>
reminder, <kbd>L</kbd> tags, <kbd>E</kbd> description, <kbd>⇧</kbd>+<kbd>L</kbd>
related items. <kbd>Enter</kbd> edits the title and <kbd>⌘</kbd>+<kbd>Enter</kbd>
opens the task's detail drawer beside the note. See
[Editing a Task From the Note](/user-guide/tasks/capturing#editing-a-task-from-the-note).

## Global Undo (Tasks)

<kbd>⌘</kbd>+<kbd>Z</kbd> undoes recent task changes within a 10-second window. Coverage includes status, priority, due date, deletion, and bulk actions.

## Input Methods

Korean, Japanese, Chinese, Vietnamese and some Hindi keyboards build each character in
steps: an input method (IME) shows the character underlined until you confirm it.
While a character is underlined, <kbd>Enter</kbd> and <kbd>Esc</kbd> go to the input
method. <kbd>Enter</kbd> confirms the character and <kbd>Esc</kbd> cancels it. Neither
saves a title, submits a field or closes a dialog.

For example, typing `이것은 제목입니다` as a note title and pressing <kbd>Enter</kbd>
while `다` is still underlined keeps the whole title. With a Korean keyboard that one
<kbd>Enter</kbd> also saves the title. With a Japanese keyboard it confirms the text,
and a second <kbd>Enter</kbd> saves it.

The note editor handles input methods the same way.

## Customizing

Open [Settings → Keyboard Shortcuts](/user-guide/settings#keyboard-shortcuts), find a row, and click to capture a new binding. A rebind applies immediately — no restart — and the old chord stops working, including the one shown next to the matching menu-bar item. Conflicts are flagged inline. While a row is waiting for keys, the app's own shortcuts pause, so pressing <kbd>⌘</kbd>+<kbd>K</kbd> to record it does not also open search. **Reset All** restores defaults; it's only visible if you've made changes.

Rebinds are saved per vault: switching vaults switches to that vault's bindings.

The <kbd>⌘</kbd>+<kbd>+</kbd> alias for zoom in only applies while Zoom In keeps its default binding. <kbd>⌘</kbd>+<kbd>P</kbd> opens the command palette. It does not open search.

Editor formatting rows (Bold, Italic, Underline, Strikethrough, Inline code) are shown for reference and cannot be reassigned: the note editor owns those keys.

You can also set a **Global Capture** hotkey there to open quick capture from any app, and a **Sticky** hotkey (`Cmd`/`Ctrl` + `Shift` + `M` by default) to open the [Sticky](/user-guide/sticky). Both sit under **System-wide** and need no extra system permission.

On **Linux with a Wayland session**, neither hotkey works, and neither does the built-in quick capture hotkey (`Cmd`/`Ctrl` + `Shift` + `Space`). Under Wayland the desktop, not the app, controls the keyboard, so apps cannot register system-wide hotkeys. A row with a hotkey set says it "can't be used as a global shortcut", and a new combination is not saved. Shortcuts inside the app work as usual. Under an X11 (Xorg) session both hotkeys work as on macOS and Windows. To check which session you have, run `echo $XDG_SESSION_TYPE`. See [Settings → Global Capture](/user-guide/settings#global-capture).

### New note in a folder

To create notes straight in a folder you use often, give that folder its own shortcut. In [Settings → Keyboard Shortcuts](/user-guide/settings#keyboard-shortcuts), under **New note in folder**, click **Add folder**, pick the folder, and press the chord. Pressing the chord anywhere in the app creates a note in that folder, with the folder's default template, and opens it. The sidebar does not need to be open.

- Each folder takes one chord. Click the folder name to point the shortcut at another folder, click the keys to record a new chord, or remove it with the trash button.
- A chord that another shortcut already uses, including an editor key such as <kbd>⌘</kbd>+<kbd>B</kbd>, is flagged inline and not saved. Use a chord with <kbd>⌘</kbd> / <kbd>Ctrl</kbd> if you want it to work while you type in a note.
- Renaming or moving the folder in Memry carries the shortcut along. If the folder is deleted, or renamed outside Memry, the shortcut says the folder no longer exists instead of recreating it, and its row in settings is marked so you can pick another folder.
- Folder shortcuts are saved per vault on this device and do not sync. **Reset All** leaves them in place.
