import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-the-menu',
    title: 'Open the slash menu',
    content: (
      <>
        <ol>
          <li>
            Open a note in the desktop app. Click at the end of the line you want to change, such as{' '}
            <strong>Move the credit away from the gutter.</strong>
          </li>
          <li>
            Press <kbd>Space</kbd>, then type <kbd>/</kbd> to open the block menu.
          </li>
        </ol>
        <p>
          To insert a new block instead, start on an empty line and type <kbd>/</kbd> without a
          space.
        </p>
      </>
    )
  },
  {
    id: 'filter-blocks',
    title: 'Find Check List',
    content: (
      <>
        <ol start={3}>
          <li>
            Keep typing until the line ends in <kbd>/check</kbd>. Look for{' '}
            <strong>Check List</strong> under <strong>Blocks</strong>.
          </li>
        </ol>
        <a
          href="/guides/insert-blocks-with-slash-commands/menu.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/insert-blocks-with-slash-commands/menu.webp"
            width="690"
            height="282"
            alt="Typing /check at the end of the credit instruction highlights Check List in the slash menu."
          />
        </a>
      </>
    )
  },
  {
    id: 'apply-the-command',
    title: 'Turn the bullet into a checkbox',
    content: (
      <>
        <ol start={4}>
          <li>
            Press <kbd>Enter</kbd> while <strong>Check List</strong> is highlighted.
          </li>
        </ol>
        <p>
          The command disappears. An empty checkbox replaces the bullet, and the words stay in
          place. The trim and scan instructions remain ordinary bullets.
        </p>
        <a
          href="/guides/insert-blocks-with-slash-commands/reopen.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/insert-blocks-with-slash-commands/reopen.webp"
            width="666"
            height="142"
            alt="Only Move the credit away from the gutter has an unchecked box in the reopened print proof."
          />
        </a>
        <p>
          Once the credit is clear of the fold on the paper proof, click the box to mark it done.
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
          <Link to="/features/notes">Explore notes</Link>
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

export function SlashCommandsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="slashCommands" />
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
            <h1>Insert blocks with slash commands</h1>
            <p>
              Turn a bullet into a checkbox without retyping the line. In this print proof, one of
              Lea’s pencil marks needs a follow-up before the page goes to press.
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
