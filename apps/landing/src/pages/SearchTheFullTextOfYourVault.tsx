import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/search-the-full-text-of-your-vault'

const sections = [
  { id: 'search-for-words', title: 'Search for words you remember' },
  { id: 'open-the-match', title: 'Read the match and open the note' },
  { id: 'search-scope', title: 'What vault search covers' },
  { id: 'related-guides', title: 'Related guides' }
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

export function SearchTheFullTextOfYourVaultPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="searchTheFullTextOfYourVault" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Search the full text of your vault</h1>
          <p>
            Find a note in MemryNote on desktop by words in its body, even if you forget its title.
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
          <section id="search-for-words">
            <h2>Search for words you remember</h2>
            <p>
              Before reviewing the Studio North estimate with Lea, Maya needs to check whether
              translated biographies are included. She remembers those words, not where she wrote
              them.
            </p>
            <ol>
              <li>
                Open your vault in the desktop app. Click the magnifier labelled{' '}
                <strong>Search or jump to…</strong> in the sidebar, or press <kbd>⌘</kbd> +{' '}
                <kbd>K</kbd> on Mac or <kbd>Ctrl</kbd> + <kbd>K</kbd> on Windows and Linux.
              </li>
              <li>
                In <strong>Search notes, tasks, journal, inbox…</strong>, type the words you
                remember. Maya types <strong>translated biographies</strong>.
              </li>
            </ol>
          </section>
          <section id="open-the-match">
            <h2>Read the match and open the note</h2>
            <ol start={3}>
              <li>
                Under <strong>Notes</strong>, look for <strong>Website Redesign Brief</strong> in{' '}
                <strong>Studio North</strong>. The snippet beneath the row highlights the words from
                the note body. If the preview is visible, <strong>Matches</strong> shows the
                surrounding sentence.
              </li>
              <li>
                With the brief selected, choose <strong>Open note</strong> or press <kbd>Enter</kbd>
                .
              </li>
            </ol>
            <a href={`${media}/body-search.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/body-search.webp`}
                width="820"
                height="552"
                alt="Search for translated biographies finds Website Redesign Brief in Studio North. The result snippet and Matches preview highlight the words from the note body."
              />
            </a>
            <p>
              The brief opens in the editor. Scroll to <strong>Leave out of the estimate</strong> to
              confirm that translated biographies are out of scope.
            </p>
            <a href={`${media}/opened-brief.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/opened-brief.webp`}
                width="918"
                height="516"
                alt="The opened Website Redesign Brief lists translated biographies under Leave out of the estimate."
              />
            </a>
            <p>
              Searching for <strong>Website Redesign Brief</strong> also finds the note by title. In
              that search there’s no matching line from the body. In a narrow desktop window, use
              the snippet beneath the result instead of the side preview.
            </p>
          </section>
          <section id="search-scope">
            <h2>What vault search covers</h2>
            <p>
              Search looks in the vault open on this device, not in other vaults or files outside
              it. It searches note and journal titles and bodies, task descriptions, captured Inbox
              text, and other <a href={`${DOCS_URL}/user-guide/search#scope`}>supported fields</a>.
              If search shows that it’s still indexing, results may be incomplete until it finishes.
            </p>
            <p>
              This walkthrough shows the desktop interface. For the mobile layout, see{' '}
              <a href={`${DOCS_URL}/user-guide/search#on-iphone`}>Search on iPhone</a>.
            </p>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <Link to="/features/filter-and-search-the-inbox">Filter and search the inbox</Link>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/search#search-syntax`}>
                  Use search syntax and filters
                </a>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
