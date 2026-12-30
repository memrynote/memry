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
    id: 'insert-a-toggle',
    title: 'Insert a toggle list',
    content: (
      <>
        <p>
          In the Lisbon itinerary, the group still meets by the clock at Rossio. Put the rainy-day
          route under a toggle so the meetup stays visible whether or not you need the backup plan.
        </p>
        <ol>
          <li>
            Open an editable note in the desktop app. Start on an empty line below the meetup.
          </li>
          <li>
            Type <kbd>/toggle</kbd>. When <strong>Toggle List</strong> is highlighted, press{' '}
            <kbd>Enter</kbd>.
          </li>
          <li>
            Type <strong>If the ridge disappears</strong> as the toggle label. The arrow next to it
            opens and closes the details. The label stays visible either way.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'nest-the-details',
    title: 'Put the backup route inside the toggle',
    content: (
      <>
        <ol start={4}>
          <li>
            Click the arrow next to the label. In the empty toggle, click{' '}
            <strong>Empty toggle. Click to add a block.</strong>
          </li>
          <li>
            Type <strong>Take the inland route and buy the palace ticket at the door.</strong> Then
            press <kbd>Enter</kbd> to add another line inside the toggle.
          </li>
        </ol>
        <p>
          Put any other details that should disappear at the same indentation. For example, add the
          covered lunch spot by the fountain and a link to <strong>Sintra in the rain</strong>. Keep
          the meetup outside the toggle so no one has to open it to find the meeting point.
        </p>
        <a href="/guides/create-a-toggle-list/expanded.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-toggle-list/expanded.webp"
            width="510"
            height="263"
            alt="The open toggle under the Rossio meetup shows where to buy the palace ticket, the covered lunch spot, and a link to Sintra in the rain."
          />
        </a>
      </>
    )
  },
  {
    id: 'fold-and-reopen',
    title: 'Collapse the toggle and check the result',
    content: (
      <>
        <ol start={6}>
          <li>
            Click the arrow to collapse the route. The meetup and toggle label stay visible. Click
            the arrow again to bring back the route.
          </li>
        </ol>
        <p>
          If a route line stays visible while the toggle is closed, expand the toggle and check that
          the line is indented under the label. Collapsing hides only the blocks inside the toggle.
        </p>
        <a href="/guides/create-a-toggle-list/collapsed.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-toggle-list/collapsed.webp"
            width="510"
            height="195"
            alt="The collapsed toggle shows If the ridge disappears, with the Rossio meetup above and Day three below. The backup route is hidden."
          />
        </a>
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
          <Link to="/features/insert-blocks-with-slash-commands">
            Insert blocks with slash commands
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link two notes</a>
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

export function CreateToggleListPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="createToggleList" />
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
          <h1>Create a toggle list</h1>
          <p>
            Keep a short label visible in your note and tuck the details underneath it. In this
            desktop guide, you’ll make a rainy-day route you can show or hide with one click.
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
