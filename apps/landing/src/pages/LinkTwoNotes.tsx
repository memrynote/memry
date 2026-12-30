import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'insert-a-wiki-link',
    title: 'Insert a wiki link',
    content: (
      <>
        <p>
          Open the desktop app with two notes in the same vault. You need to be able to edit the
          note you are writing in. You do not need to edit the note you want to link to.
        </p>
        <p>
          Maya and Sam plan to take the train from Rossio. If clouds hide the ridge, they can take
          the inland route instead. Maya links to Sam’s route from the day-two plan so she can find
          the details without copying them into the itinerary.
        </p>
        <ol>
          <li>
            Open <strong>Lisbon Itinerary</strong>. Click in the day-two paragraph where the
            reference belongs.
          </li>
          <li>
            Type <code>[[</code>, then start typing <code>Sintra</code>. MemryNote lists matching
            notes as you type.
          </li>
          <li>
            Click <strong>Sintra in the rain</strong>, or highlight that result and press{' '}
            <kbd>Enter</kbd>. The title appears as a wiki link in the sentence.
          </li>
        </ol>
        <a href="/guides/link-two-notes/choose-note.webp" className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/link-two-notes/choose-note-mobile.webp"
              width="640"
              height="224"
            />
            <img
              src="/guides/link-two-notes/choose-note.webp"
              width="694"
              height="480"
              alt="Typing double brackets and Sintra in Lisbon Itinerary highlights Sintra in the rain in the suggestions."
            />
          </picture>
        </a>
        <p>
          If you do not see the note, check its title before choosing a result. If two notes share
          the title, check the folder shown under each result.
        </p>
      </>
    )
  },
  {
    id: 'follow-the-link',
    title: 'Follow the link and check the backlink',
    content: (
      <>
        <ol start={4}>
          <li>
            Click <strong>Sintra in the rain</strong> in the itinerary. The route note opens. Its
            wet-weather plan keeps the walk in town and avoids the high paths.
          </li>
        </ol>
        <a href="/guides/link-two-notes/follow-note.webp" className="block cursor-zoom-in">
          <img
            src="/guides/link-two-notes/follow-note.webp"
            width="694"
            height="468"
            alt="Sintra in the rain opens to Sam’s folded map and the wet-weather instruction to stay off the high paths."
          />
        </a>
        <ol start={5}>
          <li>
            Scroll below the route note’s body to its backlinks. If the list is collapsed, click the
            notes and references count to expand it. Expand <strong>Lisbon Itinerary</strong> and
            click the excerpt to return to the source.
          </li>
        </ol>
        <a href="/guides/link-two-notes/backlink.webp" className="block cursor-zoom-in">
          <img
            src="/guides/link-two-notes/backlink.webp"
            width="666"
            height="176"
            alt="The expanded Lisbon Itinerary backlink shows the sentence about the inland loop."
          />
        </a>
        <p>
          You write the wiki link in the source note. MemryNote lists the backlink on the
          destination so you can see which notes point there. It does not insert a second link into
          the destination’s text.
        </p>
      </>
    )
  },
  {
    id: 'link-existing-words',
    title: 'Turn words you already wrote into a link',
    content: (
      <p>
        Select words such as “the inland loop” and choose <strong>Link to note</strong> in the
        selection toolbar. Pick <strong>Sintra in the rain</strong>. The selected words stay
        visible, but they now open the route note. Use this when the note’s title would interrupt
        the sentence.
      </p>
    )
  },
  {
    id: 'link-a-website-instead',
    title: 'Link a website instead',
    content: (
      <p>
        A wiki link points to a note in your vault. For a website, paste its address instead. Choose{' '}
        <strong>Mention</strong> in <strong>Paste as</strong> if you want an inline link you can
        hover over for page details. That web preview does not create a note backlink.
      </p>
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
          <Link to="/features/preview-a-web-link">Preview a web link</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links#linking-to-a-heading`}>
            Link to a specific heading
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function LinkTwoNotesPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="linkTwoNotes" />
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
          <h1>Link two notes</h1>
          <p>Link to another note in your desktop vault, then use its backlink to return.</p>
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
