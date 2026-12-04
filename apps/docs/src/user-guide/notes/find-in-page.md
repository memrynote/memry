# Find in Page

Search the current note with <kbd>⌘</kbd>+<kbd>F</kbd>. For global search, use [Search](/user-guide/search) instead.

<!-- screenshot: find-in-page bar at the top of a note -->

## Opening the Bar

Press <kbd>⌘</kbd>+<kbd>F</kbd> while focused on a note or a journal day. A small bar appears at the top right with:

- Query input
- Match counter: `3/12` means the third of twelve matches, and `0` means no match
- Close button

The bar has no arrow buttons and no options. You move between matches from the keyboard.

## Navigating Matches

| Action         | Shortcut                           |
| -------------- | ---------------------------------- |
| Next match     | <kbd>Enter</kbd>                   |
| Previous match | <kbd>⇧</kbd>+<kbd>Enter</kbd>      |
| Close          | <kbd>Esc</kbd> or the close button |

Matches are highlighted inline. Typing a query or moving to the next or previous match scrolls the active match into view. Otherwise the note scrolls freely while the bar is open, and stays where you leave it.

## Matching

Matching always ignores case: `memo` finds `Memo` and `MEMO`. It also matches inside words, so `memo` finds `memory`. There is no case-sensitive or whole-word option.

## Scope

Find-in-page is **local to the current note**. To search across notes, journals, tasks, and the inbox, open [Search](/user-guide/search) with <kbd>⌘</kbd>+<kbd>K</kbd>.

## Large Files

A markdown file too big for the editor opens in the read-only large-file viewer. <kbd>⌘</kbd>+<kbd>F</kbd> opens the same bar there. While the search is still reading the file, the counter shows how many matches it has found so far. When there are more matches than the viewer can step through, the counter reads like `3/500 of 2000`: the third of the 500 matches you can step to, out of 2000 in the file.

## PDFs

The PDF viewer has no find. The find bar does not search PDF text.

## Performance

Find runs against the rendered document, so it sees what you see (including code blocks, list items, callout text). It does not cross block boundaries that aren't visually adjacent.

Typing in the bar is debounced: on a long note the matches update a moment after you stop typing rather than on every character. Whatever you typed last always gets searched, and pressing <kbd>Enter</kbd> or <kbd>⇧</kbd>+<kbd>Enter</kbd> searches straight away instead of waiting. Editing the note while the bar is open re-runs the search too, so the match count and highlights stay in step with the text. That refresh keeps the active match and does not move the view.
