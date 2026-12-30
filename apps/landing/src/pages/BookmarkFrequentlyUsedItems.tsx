import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/bookmark-frequently-used-items'

function BookmarkStill({ file, alt }: { file: string; alt: string }) {
  const src = `${media}/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width="1300" height="900" alt={alt} />
    </a>
  )
}

const sections = [
  {
    id: 'bookmark-a-note',
    title: 'Bookmark a note',
    content: (
      <>
        <p>
          In <strong>Winter issue</strong>, Maya has marked up a half-page print proof. She keeps
          returning to <strong>East Quay Library</strong> for the photo sequence and the note about
          waiting for Lea’s approval. She bookmarks the library note so she can open it without
          going back through the print brief.
        </p>
        <ol>
          <li>
            Open your vault in the desktop app. Under <strong>Collections</strong>, find the note
            you want to keep handy. Maya opens <strong>Studio North</strong>.
          </li>
          <li>
            Right-click <strong>East Quay Library</strong> and choose <strong>Bookmark</strong>.
          </li>
        </ol>
        <BookmarkStill
          file="bookmark-menu"
          alt="The East Quay Library note menu shows Bookmark under Reveal in Finder. Winter issue is open beside it."
        />
      </>
    )
  },
  {
    id: 'reopen-from-bookmarks',
    title: 'Reopen it from Bookmarks',
    content: (
      <>
        <ol start={3}>
          <li>
            In the sidebar, expand <strong>Bookmarks</strong> if it’s collapsed.
          </li>
          <li>
            Click <strong>East Quay Library</strong> to open the original note. It still appears
            under <strong>Studio North</strong> in <strong>Collections</strong>.
          </li>
        </ol>
        <BookmarkStill
          file="bookmark-destination"
          alt="East Quay Library appears under Bookmarks and in its Studio North folder. The original note is open to the photo sequence."
        />
      </>
    )
  },
  {
    id: 'remove-a-bookmark',
    title: 'Remove the shortcut, not the note',
    content: (
      <>
        <p>
          When you no longer need the shortcut, right-click the note in its original folder and
          choose <strong>Remove from Bookmarks</strong>, not <strong>Delete</strong>. Only the
          shortcut disappears from <strong>Bookmarks</strong>.
        </p>
        <p>
          Maya can still open <strong>East Quay Library</strong> from <strong>Studio North</strong>{' '}
          or from the outgoing links in <strong>Winter issue</strong>. Removing the bookmark doesn’t
          move the note, change its text, or break that link.
        </p>
        <BookmarkStill
          file="after-removal"
          alt="Bookmarks says No bookmarks yet. East Quay Library is still in Studio North and open with its photo sequence intact."
        />
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
        </li>
        <li>
          <Link to="/features/customize-your-home-dashboard">Customize your home dashboard</Link>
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

export function BookmarkFrequentlyUsedItemsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="bookmarkFrequentlyUsedItems" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
            </nav>
            <h1>Bookmark frequently used items</h1>
            <p>
              Keep a note you use often in the desktop sidebar, then remove the shortcut when you’re
              done without moving or deleting the note.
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
