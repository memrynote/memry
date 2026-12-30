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
    id: 'add-a-callout',
    title: 'Add a callout',
    content: (
      <>
        <ol>
          <li>
            Open an editable note in MemryNote on desktop. In <strong>East Quay Library</strong>,
            click at the end of the paragraph that starts <q>Hold the first picture</q>.
          </li>
          <li>
            Type a space and <kbd>/callout</kbd>. When <strong>Callout</strong> is selected, press{' '}
            <kbd>Enter</kbd>. The paragraph becomes an Info callout, keeping the text and the link
            to Lea’s note.
          </li>
        </ol>
        <a
          href="/guides/highlight-important-text-with-callouts/slash.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/highlight-important-text-with-callouts/slash.webp"
            width="708"
            height="609"
            alt="East Quay Library with the Callout command selected after the publication warning."
          />
        </a>
        <p>
          Starting from scratch? Type <kbd>/callout</kbd> on an empty line, choose{' '}
          <strong>Callout</strong>, and write the instruction inside the new block.
        </p>
      </>
    )
  },
  {
    id: 'change-the-type',
    title: 'Change the callout type',
    content: (
      <>
        <ol start={3}>
          <li>Click the icon at the start of the callout to open the type menu.</li>
          <li>
            Choose <strong>Warning</strong>. The icon and color change; the instruction stays the
            same.
          </li>
        </ol>
        <a
          href="/guides/highlight-important-text-with-callouts/type.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/highlight-important-text-with-callouts/type.webp"
            width="708"
            height="609"
            alt="The Info callout’s type menu is open, with Warning directly below Info."
          />
        </a>
        <p>
          In Maya’s draft, the warning belongs just below the photo list. It tells the next person
          what not to publish without breaking up the list itself. Use <strong>Tip</strong> for
          advice someone can choose to follow, or leave <strong>Info</strong> for background they
          need while reading.
        </p>
        <a
          href="/guides/highlight-important-text-with-callouts/saved.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/highlight-important-text-with-callouts/saved.webp"
            width="708"
            height="609"
            alt="The reopened East Quay Library note shows a Warning callout. It tells readers to wait for Lea Park’s approval before publishing."
          />
        </a>
      </>
    )
  },
  {
    id: 'fold-a-callout',
    title: 'Fold or reopen a callout',
    content: (
      <>
        <ol start={5}>
          <li>
            Click the arrow at the end of the callout. The text is hidden, but the type name stays
            visible.
          </li>
          <li>Click the arrow again to show the full instruction.</li>
        </ol>
        <p>
          MemryNote remembers whether the callout is open or folded when you reopen the note. Leave
          a publishing warning open while the decision is pending; fold longer background notes if
          you only need their labels while scanning.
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
          <Link to="/features/insert-blocks-with-slash-commands">
            Insert blocks with slash commands
          </Link>
        </li>
        <li>
          <Link to="/features/format-text-with-markdown-shortcuts">
            Format text with Markdown shortcuts
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/editing#your-own-callout-types`}>
            Create your own callout types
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

export function CalloutsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="callouts" />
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
          <h1>Highlight important text with callouts</h1>
          <p>
            Set an instruction apart from the rest of a note with a callout, a block with its own
            icon and color. In Maya’s East Quay Library draft, the photo order is already decided.
            What matters now is that the first picture stays on hold until Lea clears it.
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
