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
    id: 'choose-a-tag',
    title: 'Choose the notes that need the field',
    content: (
      <>
        <p>
          Maya and Sam need a rain plan for their Sintra outing. Maya wants to see the fallback
          without rereading the whole route note. She uses <strong>#lisbon-outing</strong> for route
          notes so the packing list does not get an outing field too.
        </p>
        <ol>
          <li>
            In your desktop vault, open the <strong>Tags</strong> hub from the sidebar. Select an
            existing tag or use <strong>New tag</strong> to create <strong>lisbon-outing</strong>.
          </li>
          <li>
            For this example, add the tag in the tags row of <strong>Sintra in the rain</strong> and{' '}
            <strong>Lisbon by tram</strong>. Keep their broader <strong>#lisbon</strong> tag.
          </li>
          <li>
            Open <strong>#lisbon-outing</strong> from the Tags hub. Click <strong>Edit tag</strong>{' '}
            to open its settings beside the table.
          </li>
        </ol>
        <a href="/guides/define-fields-for-a-tag/table.webp" className="block cursor-zoom-in">
          <img
            src="/guides/define-fields-for-a-tag/table.webp"
            width="920"
            height="154"
            alt="Edit tag above the lisbon-outing table, which lists Lisbon by tram and Sintra in the rain."
          />
        </a>
      </>
    )
  },
  {
    id: 'add-a-field',
    title: 'Give the field a name and type',
    content: (
      <>
        <ol start={4}>
          <li>
            Under <strong>Fields</strong>, click <strong>Add field</strong> and type{' '}
            <strong>Rain fallback</strong> in <strong>Field name</strong>.
          </li>
          <li>
            Under <strong>New field type</strong>, choose <strong>Text</strong>. The new field
            appears in the <strong>Fields</strong> list. Adding it does not fill in any notes.
          </li>
        </ol>
        <a href="/guides/define-fields-for-a-tag/field.webp" className="block cursor-zoom-in">
          <img
            src="/guides/define-fields-for-a-tag/field.webp"
            width="440"
            height="319"
            alt="Settings for lisbon-outing show one field, Rain fallback, with the Text type."
          />
        </a>
        <p>
          Use Text when the answer is a short instruction, like where to go if it rains. Use Date
          when the answer is a date or Checkbox when you only need yes or no.
        </p>
        <p>
          If you already use a property for the same information, pick it under{' '}
          <strong>Existing properties</strong> instead. Tags that share a property also share its
          type and options. Choose a different name if the two fields mean different things.
        </p>
      </>
    )
  },
  {
    id: 'fill-and-check-the-field',
    title: 'Fill in a value and check it',
    content: (
      <>
        <ol start={6}>
          <li>
            Open <strong>Sintra in the rain</strong>. In the note’s properties, find{' '}
            <strong>Rain fallback</strong> in the group for <strong>#lisbon-outing</strong>.
          </li>
          <li>
            Enter <strong>Walk into town and leave the high paths alone</strong>. Reopen the note to
            check that the value is still there.
          </li>
          <li>
            Open <strong>Lisbon by tram</strong>. It has the same field, but the value is blank
            until you enter one for that note.
          </li>
        </ol>
        <figure>
          <a href="/guides/define-fields-for-a-tag/note.webp" className="block cursor-zoom-in">
            <img
              src="/guides/define-fields-for-a-tag/note.webp"
              width="908"
              height="762"
              alt="In the reopened Sintra in the rain note, Rain fallback says Walk into town and leave the high paths alone."
            />
          </a>
          <figcaption className="text-sm">
            Cover photo:{' '}
            <a href="https://commons.wikimedia.org/wiki/File:Sintra_-_Palacio_da_Pena_(20332995770)_(cropped2).jpg">
              Singa Hitam
            </a>
            , <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>, cropped.
          </figcaption>
        </figure>
        <p>
          The tag defines the field. Each note keeps its own value. A mention of{' '}
          <strong>#lisbon-outing</strong> in the body of the itinerary is not enough to give the
          itinerary the field. Add the tag to the note’s tags row when the note itself needs the
          field.
        </p>
        <p>
          If you later remove the field from the tag, notes keep any filled values as their own
          properties. An empty field writes nothing to the note file.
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
          <a href={`${DOCS_URL}/user-guide/notes/properties-tags#tags-row`}>
            Add tags in a note’s tags row
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/tags-with-fields#relations`}>
            Use a relation field to link notes
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/folder-view#tags-with-fields`}>
            View tagged notes in a table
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

export function DefineFieldsForATagPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="defineFieldsForATag" />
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
          <h1>Define fields for a tag</h1>
          <p>
            Give notes with the same tag a shared set of fields in MemryNote on desktop, while
            keeping each note’s values separate.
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
  )
}
