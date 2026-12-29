import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'select-the-notes',
    title: 'Select the notes to change',
    content: (
      <>
        <ol>
          <li>
            In the MemryNote desktop app, find a folder under <strong>Collections</strong>. Hover
            over the folder and click <strong>Open folder view</strong>, the grid button.
          </li>
          <li>
            Switch to <strong>Table</strong>. Check the box at the left of each note you want to
            edit. The action bar at the bottom shows how many rows you selected.
          </li>
        </ol>
        <p>
          Maya needs two notes for Lea’s paper proof: <strong>East Quay Library</strong> has the
          photo options, and <strong>Winter issue</strong> has the layout and trim notes. She checks
          those two rows in <strong>Studio North</strong> and leaves{' '}
          <strong>Website Redesign Brief</strong> unchecked.
        </p>
        <a
          href="/guides/edit-multiple-notes-at-once/selection.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/edit-multiple-notes-at-once/selection.webp"
            width="887"
            height="420"
            alt="East Quay Library and Winter issue are checked. Website Redesign Brief is unchecked, and the action bar shows 2 selected."
          />
        </a>
        <p>
          If you only need a few notes, use their row checkboxes instead of{' '}
          <strong>Select all notes</strong> in the header. The header checkbox can select rows
          beyond the part of the table you can see, including notes in subfolders listed in the
          view. Check the selected count before you act.
        </p>
        <p>
          Search or expand groups before you select. The table’s search box and collapsed groups can
          hide a checked row without deselecting it. If you change what the table shows, click{' '}
          <strong>Clear selection</strong> (the × in the action bar), then check the rows again.
          Opening a different folder does not carry the selection over.
        </p>
      </>
    )
  },
  {
    id: 'add-the-same-tag',
    title: 'Add the same tag to the selection',
    content: (
      <>
        <ol start={3}>
          <li>
            Confirm the bar reads <strong>2 selected</strong>. Click <strong>Add tag</strong>.
          </li>
          <li>
            To reuse a tag, click its suggestion. To create a tag for these notes, type{' '}
            <strong>paper-proof</strong> in <strong>Tag name</strong> and press <kbd>Enter</kbd>.
          </li>
        </ol>
        <a href="/guides/edit-multiple-notes-at-once/add-tag.webp" className="block cursor-zoom-in">
          <img
            src="/guides/edit-multiple-notes-at-once/add-tag.webp"
            width="887"
            height="420"
            alt="The Add tag popover contains paper-proof in the Tag name field, with 2 selected in the action bar."
          />
        </a>
        <ol start={5}>
          <li>
            Check the <strong>Tags</strong> column. The tag appears on the two proof notes, not on
            the website brief. Open either proof note to see the new tag beside its existing tags.
          </li>
        </ol>
        <a
          href="/guides/edit-multiple-notes-at-once/tagged-notes.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/edit-multiple-notes-at-once/tagged-notes.webp"
            width="887"
            height="420"
            alt="The Tags column shows paper-proof on East Quay Library and Winter issue. Website Redesign Brief still has only client and strategy."
          />
        </a>
        <p>
          Adding a tag keeps each note’s other tags and text. Tags and icons apply to Markdown
          notes, not attachment rows such as PDFs or images. The selected count is a row count, so
          select just the Markdown notes when you want the number to match your edit.
        </p>
      </>
    )
  },
  {
    id: 'other-bulk-actions',
    title: 'Move, set icons, copy links, or export',
    content: (
      <>
        <ul>
          <li>
            <strong>Move</strong> opens a folder picker. Choose a destination, then open that folder
            and check that the notes arrived. Move changes their location; it does not create a
            second copy.
          </li>
          <li>
            <strong>Set icon</strong> opens the icon picker. Choose one icon to replace the icons on
            the selected Markdown notes. Check their title rows for the new icon.
          </li>
          <li>
            <strong>Copy links</strong> copies one MemryNote link per selected row, each on its own
            line. Paste into a message or another note to see the links. It does not move or edit
            the notes.
          </li>
          <li>
            <strong>Export</strong> opens a separate HTML save dialog for each selected note. Save
            each file in turn. Cancel stops the remaining exports without removing files you already
            saved.
          </li>
        </ul>
        <p>
          To remove a tag or change a property, edit the individual rows instead. The action bar
          does not offer those edits across the selection.
        </p>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/create-a-folder-view">Create a folder view</Link>
        </li>
        <li>
          <Link to="/features/organize-notes-with-tags">Organize notes with tags</Link>
        </li>
        <li>
          <Link to="/features/add-properties-to-a-note">Add properties to a note</Link>
        </li>
      </ul>
    )
  }
]

function subscribeToViewport(update: () => void) {
  window.addEventListener('scroll', update, { passive: true })
  window.addEventListener('resize', update)
  return () => {
    window.removeEventListener('scroll', update)
    window.removeEventListener('resize', update)
  }
}

function currentSection() {
  const readingLine = window.innerHeight * 0.25
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function EditMultipleNotesAtOncePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="editMultipleNotesAtOnce" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
              <span aria-hidden="true">/</span>
              <Link to="/features/notes">Notes</Link>
            </nav>
            <h1>Edit multiple notes at once</h1>
            <p>
              Select notes in a desktop folder view to add one tag to the whole set without opening
              each note.
            </p>
          </header>
          <nav className="guide-contents" aria-label="On this page">
            <details className="min-[960px]:hidden">
              <summary className="cursor-pointer text-[var(--v2-ink)]">On this page</summary>
              <div className="mt-2 flex flex-col gap-3">{contents}</div>
            </details>
            <div className="hidden flex-col gap-2 min-[960px]:flex">
              <span>On this page</span>
              {contents}
            </div>
          </nav>
          <div>
            {sections.map(({ id, title, content }) => (
              <section key={id} id={id}>
                <h2>{title}</h2>
                {content}
              </section>
            ))}
          </div>
        </article>
        <V2Footer />
      </div>
    </>
  )
}
