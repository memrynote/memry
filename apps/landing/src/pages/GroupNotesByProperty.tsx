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
    id: 'open-folder-view',
    title: 'Open the folder as a table',
    content: (
      <>
        <ol>
          <li>
            In the desktop app, hover over a folder under <strong>Collections</strong> and click the
            grid icon labeled <strong>Open folder view</strong>.
          </li>
          <li>
            In the new tab, select <strong>Table</strong> if another layout is active.
          </li>
        </ol>
        <p>
          Start with a folder whose notes share a property, such as <strong>Stage</strong>. If it
          doesn’t appear in the grouping menu,{' '}
          <Link to="/features/add-properties-to-a-note">add the property to a note</Link> in the
          folder. Use the same property name on the other notes you want to track.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-property',
    title: 'Choose the property to group by',
    content: (
      <>
        <ol start={3}>
          <li>
            Click <strong>Group</strong>, the stacked-layers icon in the toolbar.
          </li>
          <li>
            Under <strong>Properties</strong>, select <strong>Stage</strong>. If the list is long,
            use the search box in the grouping menu.
          </li>
        </ol>
        <p>
          Click outside the menu to see the whole table. Notes with the same Stage sit under one
          heading. The number next to the heading counts the notes in that group.
        </p>
        <a
          href="/guides/group-notes-by-property/choose-stage.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/group-notes-by-property/choose-stage.webp"
            width="1030"
            height="375"
            alt="The Studio North grouping menu shows Stage under Properties, above the ungrouped table."
          />
        </a>
      </>
    )
  },
  {
    id: 'read-the-groups',
    title: 'Read the groups without moving notes',
    content: (
      <>
        <p>
          In <strong>Studio North</strong>, <strong>Website Redesign Brief</strong> is the only note{' '}
          <strong>In review</strong>. <strong>East Quay Library</strong> is one of two notes marked{' '}
          <strong>Draft</strong>. Maya can discuss the brief with Lea while the library case study
          waits for photo clearance.
        </p>
        <p>
          The four notes without a Stage value stay visible under <strong>(Empty)</strong>. One is{' '}
          <strong>Winter issue</strong>, a print job that doesn’t need a website review stage.
        </p>
        <a
          href="/guides/group-notes-by-property/stage-groups.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/group-notes-by-property/stage-groups.webp"
            width="1030"
            height="455"
            alt="Stage groups: four notes under Empty, including Winter issue; two under Draft, including East Quay Library; and Website Redesign Brief under In review."
          />
        </a>
        <p>
          Click a group heading to collapse its rows. Sorting only changes the order of rows;
          grouping adds headings and counts. To see only notes whose Stage is{' '}
          <strong>In review</strong>, use a filter instead. Grouping changes the view, not the notes
          or their folders. Click a note title to open the original note.
        </p>
        <p>
          To return to an ungrouped table, reopen the grouping menu and choose{' '}
          <strong>Clear grouping</strong>.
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
          <Link to="/features/create-a-folder-view">Create a folder view</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/folder-view#filtering`}>Filter a folder view</a>
        </li>
        <li>
          <Link to="/features/add-properties-to-a-note">Add properties to a note</Link>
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

export function GroupNotesByPropertyPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="groupNotesByProperty" />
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
          <h1>Group notes by property</h1>
          <p>
            In MemryNote on desktop, split a folder table by a property such as Stage. See what’s in
            review, what’s still a draft, and what has no stage set, all in the same view.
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
