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
    id: 'choose-a-shared-tag',
    title: 'Choose a tag you’ll look up again',
    content: (
      <>
        <p>
          A folder tells you where a note lives. A tag lets you find it alongside notes in other
          folders. In the desktop app, open a vault with notes you want to find together.
        </p>
        <p>
          Maya needs to pull the bench photo reference for Lea’s red half-page proof. The{' '}
          <strong>Winter issue</strong> note already has <strong>print</strong>. So does the Tide
          Books <strong>Bookshop brief</strong>, even though it lives in another folder. Maya opens{' '}
          <strong>East Quay Library</strong>, clicks <strong>+</strong> at the end of its tags row,
          and picks the existing <strong>print</strong> tag. The note keeps{' '}
          <strong>architecture</strong> and stays in <strong>Studio North</strong>.
        </p>
        <a href="/guides/organize-notes-with-tags/note-tag.webp" className="block cursor-zoom-in">
          <img
            src="/guides/organize-notes-with-tags/note-tag.webp"
            width="690"
            height="560"
            alt="East Quay Library shows architecture, case-study and print above the note’s ordered list of references."
          />
        </a>
      </>
    )
  },
  {
    id: 'open-a-tag',
    title: 'Open the tag to see what shares it',
    content: (
      <>
        <ol>
          <li>
            Expand <strong>Tags</strong> in the sidebar. Use <strong>Search tags</strong> if the
            label is hard to spot.
          </li>
          <li>
            Click <strong>print</strong>. Its results open in a tab.
          </li>
        </ol>
        <p>
          Look for <strong>Winter issue</strong>, <strong>East Quay Library</strong>, and{' '}
          <strong>Bookshop brief</strong> in the same view. The <strong>Folder</strong> column shows
          where each one still lives. A tag can also bring in tasks and inbox items that carry it.
        </p>
        <a href="/guides/organize-notes-with-tags/print-tag.webp" className="block cursor-zoom-in">
          <img
            src="/guides/organize-notes-with-tags/print-tag.webp"
            width="831"
            height="388"
            alt="The print tab lists notes from different folders, including Bookshop brief in Tide Books and Winter issue and East Quay Library in Studio North."
          />
        </a>
      </>
    )
  },
  {
    id: 'narrow-by-another-tag',
    title: 'Narrow the results with a second tag',
    content: (
      <>
        <ol start={3}>
          <li>
            Keep the <strong>print</strong> tab open. In sidebar <strong>Tags</strong>, hold{' '}
            <kbd>⌘</kbd> on Mac or <kbd>Ctrl</kbd> on Windows and Linux and click{' '}
            <strong>architecture</strong>. A regular click opens <strong>architecture</strong>{' '}
            instead.
          </li>
          <li>
            Check the bar labeled <strong>Matching all:</strong>. <strong>East Quay Library</strong>{' '}
            stays. <strong>Winter issue</strong> and <strong>Bookshop brief</strong> drop out
            because they don’t carry both tags. Open the library note to find the bench reference.
          </li>
        </ol>
        <a
          href="/guides/organize-notes-with-tags/matching-tags.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/organize-notes-with-tags/matching-tags.webp"
            width="831"
            height="385"
            alt="The print tab shows Matching all: print and architecture. East Quay Library is the only result."
          />
        </a>
        <p>
          Back in the tag tab, click the <strong>×</strong> on <strong>architecture</strong> or
          choose <strong>Clear all</strong> to return to <strong>print</strong> alone. Removing a
          filter here only changes what you see. To change what a note carries, edit its tags row on
          the note itself.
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
            Add or edit the tags on a note
          </a>
        </li>
        <li>
          <Link to="/features/organize-notes-in-nested-folders">
            Organize notes in nested folders
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/folder-view#filtering`}>
            Filter by properties in Folder View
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

export function OrganizeNotesWithTagsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="organizeNotesWithTags" />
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
          <h1>Organize notes with tags</h1>
          <p>
            Bring related notes together on desktop without moving them. Open one tag to see what
            shares it, then add a second to find the notes that match both.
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
