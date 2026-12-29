import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-save-as-template',
    title: 'Open Save as Template',
    content: (
      <>
        <p>
          Maya has a checklist for testing the Tide Books bookmark map. She wants to reuse the print
          and walk-through steps without carrying this proof’s deadline into the next one.
        </p>
        <ol>
          <li>
            Open the note you want to reuse in your desktop vault. Maya opens{' '}
            <strong>Kickoff</strong> in <strong>Tide Books</strong>.
          </li>
          <li>
            Open <strong>More actions (⋯)</strong> at the top right and choose{' '}
            <strong>Save as Template</strong>.
          </li>
        </ol>
        <p>
          You can also right-click the note in the sidebar and choose{' '}
          <strong>Save as Template</strong>.
        </p>
      </>
    )
  },
  {
    id: 'name-and-save',
    title: 'Name and save the template',
    content: (
      <>
        <ol start={3}>
          <li>
            Replace the selected note title in <strong>Template name</strong>. Maya uses{' '}
            <strong>Bookmark proof checklist</strong>.
          </li>
          <li>
            Check the tag and property counts below the name. Then click{' '}
            <strong>Save template</strong>. The note stays open and a{' '}
            <strong>Template saved</strong> message appears.
          </li>
        </ol>
        <a
          href="/guides/turn-an-existing-note-into-a-template/save-dialog.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/turn-an-existing-note-into-a-template/save-dialog.webp"
            width="512"
            height="330"
            alt="The Save note as template dialog names Bookmark proof checklist and says it will save the body, two tags, and two properties."
          />
          <span className="mt-2 block text-sm underline">
            Open full-size save dialog screenshot
          </span>
        </a>
      </>
    )
  },
  {
    id: 'check-the-copy',
    title: 'Check what the template copied',
    content: (
      <>
        <ol start={5}>
          <li>
            Click <strong>Edit template</strong> in the confirmation. If it has disappeared, open{' '}
            <strong>Settings</strong> and select <strong>Editor</strong>. In the{' '}
            <strong>Templates</strong> section, find it under <strong>My templates</strong>.
          </li>
          <li>
            Remove details that should not repeat. Maya removes <strong>Proof due</strong> from the
            template and keeps the print and walk-through steps.
          </li>
        </ol>
        <a
          href="/guides/turn-an-existing-note-into-a-template/saved-template.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/turn-an-existing-note-into-a-template/saved-template.webp"
            width="810"
            height="550"
            alt="Bookmark proof checklist shows the illustration and print tags, the Client property, and three plain checkboxes. The proof deadline is gone."
          />
          <span className="mt-2 block text-sm underline">Open full-size template screenshot</span>
        </a>
        <p>
          The template gets a separate copy of the note body, tags, and supported properties. Maya
          can remove the deadline from the template without changing the deadline in Kickoff. Later
          edits to Kickoff do not update the template. The copied tasks are plain checkboxes, so
          checking one in the template does not complete the original task.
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
          <Link to="/features/create-a-note-template">Create a template from scratch</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/templates#using-a-template`}>
            Start a new note with a template
          </a>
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
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const anchorOffset = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart)
    const anchorLine = anchorOffset - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > anchorLine) break
    current = id
  }
  return current
}

export function TurnAnExistingNoteIntoATemplatePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="turnAnExistingNoteIntoATemplate" />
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
          <h1>Turn an existing note into a template</h1>
          <p>Save a note you already use as a reusable template in the MemryNote desktop app.</p>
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
  )
}
