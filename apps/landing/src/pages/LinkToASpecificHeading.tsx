import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'choose-the-heading',
    title: 'Choose the heading',
    content: (
      <>
        <p>
          Open the note you want to link from in MemryNote on desktop. The destination needs to be
          an existing note in the same vault, and the section title needs to be a heading in the
          note body, not just bold text.
        </p>
        <ol>
          <li>
            In the note body, type <code>[[</code> and the full title of the destination note. For
            example, type <code>[[Lisbon Itinerary</code> in <strong>Sintra in the rain</strong>.
          </li>
          <li>
            Type <code>#</code> immediately after the title, before choosing the note. The dropdown
            switches from matching notes to an outline of that note’s headings. Type{' '}
            <code>Rossio</code> after the <code>#</code> to narrow the list.
          </li>
          <li>
            Click <strong>Day two · train from Rossio</strong>, or highlight it and press{' '}
            <kbd>Enter</kbd>.
          </li>
        </ol>
        <a
          href="/guides/link-to-a-specific-heading/heading-picker.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/link-to-a-specific-heading/heading-picker.webp"
            width="692"
            height="490"
            alt="In Sintra in the rain, the link picker lists three Lisbon Itinerary headings, including Day two · train from Rossio."
          />
        </a>
        <p>
          If you still see notes rather than headings, check the full title before <code>#</code>.
          If MemryNote says the note has no headings, add a heading to the destination first or link
          to the whole note instead.
        </p>
      </>
    )
  },
  {
    id: 'follow-the-link',
    title: 'Follow the link',
    content: (
      <>
        <ol start={4}>
          <li>
            Look for <strong>Day two · train from Rossio</strong> in the text you just edited.
            MemryNote shows the heading as the link label, not the full note title and brackets.
          </li>
          <li>
            Click the link. <strong>Lisbon Itinerary</strong> opens at{' '}
            <strong>Day two · train from Rossio</strong>, where Maya can read “Meet by the clock”
            without scrolling past the day-one plans.
          </li>
        </ol>
        <a
          href="/guides/link-to-a-specific-heading/heading-result.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/link-to-a-specific-heading/heading-result.webp"
            width="742"
            height="237"
            alt="Lisbon Itinerary is open at Day two · train from Rossio, with “Meet by the clock” directly below the heading."
          />
        </a>
        <p>
          A link to the whole itinerary tells Maya which note to open. A heading link also tells
          MemryNote where to land. Use one when the section matters more than the document’s
          opening.
        </p>
      </>
    )
  },
  {
    id: 'heading-link-syntax',
    title: 'Read and write the link syntax',
    content: (
      <>
        <ul>
          <li>
            <code>[[Note#Heading]]</code> opens a heading in another note. Use the heading’s text,
            including its spaces: <code>[[Lisbon Itinerary#Day two · train from Rossio]]</code>.
          </li>
          <li>
            <code>[[#Heading]]</code> jumps to a heading in the note that contains the link. For
            example, put <code>[[#Day two · train from Rossio]]</code> at the top of{' '}
            <strong>Lisbon Itinerary</strong> to jump within that note.
          </li>
          <li>
            <code>[[Note#Parent#Heading]]</code> also works. MemryNote looks for the last heading
            name; the parent part does not distinguish two headings with the same name.
          </li>
          <li>
            <code>[[Note#Heading|label]]</code> sets your own visible text. For example,{' '}
            <code>[[Lisbon Itinerary#Day two · train from Rossio|where to meet]]</code> reads “where
            to meet” and opens the same section.
          </li>
        </ul>
        <p>
          The picker uses that last form too, with the heading itself as the label:{' '}
          <code>[[Lisbon Itinerary#Day two · train from Rossio|Day two · train from Rossio]]</code>.
          Put the cursor immediately beside the link with an arrow key to see the saved Markdown.
          Move away to see the label again.
        </p>
      </>
    )
  },
  {
    id: 'when-the-link-misses',
    title: 'When the link misses the heading',
    content: (
      <>
        <p>
          MemryNote matches heading text, not its place in the note. If two headings have the same
          text, the link lands on the first. If the heading was renamed or removed but the note
          still exists, the link opens the note without jumping to that section.
        </p>
        <p>
          To fix the link, place the cursor just after it and press <kbd>Backspace</kbd> once. With
          the link open for editing, replace the old heading after <code>#</code> by choosing the
          current heading from the dropdown. Click the link again to check where it lands.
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
          <Link to="/features/link-two-notes">Link two notes and use backlinks</Link>
        </li>
        <li>
          <Link to="/features/find-text-in-the-current-note">Find text in the current note</Link>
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function LinkToASpecificHeadingPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="linkToASpecificHeading" />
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
          <h1>Link to a specific heading</h1>
          <p>
            Open the exact section someone needs in a long note, without sending them to the top to
            find it themselves.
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
