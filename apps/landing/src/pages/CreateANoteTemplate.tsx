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
    id: 'start-a-template',
    title: 'Start a template',
    content: (
      <>
        <p>
          Open a vault in the desktop app. In <strong>Settings</strong>, open{' '}
          <strong>Editor</strong> and scroll to <strong>Templates</strong>. Choose{' '}
          <strong>New template</strong> under <strong>My templates</strong>. The editor opens an
          unsaved draft.
        </p>
        <a href="/guides/create-a-note-template/new-template.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-note-template/new-template.webp"
            width="718"
            height="355"
            alt="The Templates section of Editor settings shows the New template button next to My templates."
          />
        </a>
        <p>
          Already have a layout you like? Open a template under <strong>Built-in</strong> and click{' '}
          <strong>Duplicate &amp; Edit</strong>. Make your changes in the copy. The built-in
          template stays read-only.
        </p>
      </>
    )
  },
  {
    id: 'write-and-save',
    title: 'Write and save the reusable parts',
    content: (
      <>
        <p>
          Maya checks each Studio North print proof before Lea signs it off. For the winter issue,
          that means scanning the code on paper and making sure the credit clears the gutter.
        </p>
        <ol>
          <li>
            Name the template <strong>Print proof checklist</strong>.
          </li>
          <li>
            Add a <strong>Paper checks</strong> heading with checkboxes for scanning the printed
            code and checking the credit. Add a <strong>Sign-off</strong> heading for the decision.
          </li>
          <li>
            Click <strong>Create Template</strong>. The button changes to <strong>Update</strong>.
            The saved template now appears under <strong>My templates</strong>.
          </li>
        </ol>
        <a
          href="/guides/create-a-note-template/template-draft.webp"
          className="block cursor-zoom-in"
        >
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/create-a-note-template/template-draft-mobile.webp"
              width="540"
              height="330"
            />
            <img
              src="/guides/create-a-note-template/template-draft.webp"
              width="1064"
              height="387"
              alt="The Print proof checklist draft shows Paper checks, two unchecked boxes, and a Sign-off prompt."
            />
          </picture>
        </a>
        <p>
          Put the steps that repeat in the template. Leave the trim size, due date, and final
          decision for the individual note. A checkbox in the template is a starting point, not a
          task on your list.
        </p>
        <p>
          The first save needs <strong>Create Template</strong>. After that, edits to the template
          save as you type. Reopen the saved template from <strong>My templates</strong> when you
          want to change what future notes start with.
        </p>
      </>
    )
  },
  {
    id: 'use-the-saved-template',
    title: 'Try it in a blank note',
    content: (
      <>
        <ol>
          <li>
            Create a blank note called <strong>Winter issue proof check</strong>. Leave the body
            empty.
          </li>
          <li>
            Open <strong>More actions</strong> at the top right. Choose{' '}
            <strong>Apply Template</strong>, select <strong>Print proof checklist</strong>, then
            click <strong>Apply Template</strong>.
          </li>
          <li>
            Check that <strong>Paper checks</strong> and <strong>Sign-off</strong> appear under the
            note title. Add the winter issue’s details in the note, not in the template.
          </li>
        </ol>
        <a
          href="/guides/create-a-note-template/proof-check-note.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/create-a-note-template/proof-check-note.webp"
            width="615"
            height="411"
            alt="Winter issue proof check contains the two template sections, plus the 180 by 118 millimeter trim and a link to Winter issue."
          />
        </a>
        <p>
          Applying fills the note. It does not change the saved template. Use a blank note for this
          check: applying to a note that already has text replaces its body if you confirm.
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
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/templates#saving-a-note-as-a-template`}>
            Save a note as a template
          </a>{' '}
          copies the contents of a note you already wrote into a separate template.
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/templates#inserting-a-template-at-the-cursor`}>
            Insert a template at the cursor
          </a>{' '}
          adds the template body without replacing existing text.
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

export function CreateANoteTemplatePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="createANoteTemplate" />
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
          <h1>Create a note template</h1>
          <p>Save a layout you can reuse in desktop notes, then try it in a blank note.</p>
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
