import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import {
  NotePlanDestinationsIllustration,
  NotePlanFolderIllustration
} from '@/v2/pages/guides/NotePlanImportIllustration'

const sections = [
  {
    id: 'choose-the-noteplan-folder',
    title: 'Choose the NotePlan folder',
    content: (
      <>
        <ol>
          <li>
            Open the destination vault in MemryNote on desktop. Have a local copy of your NotePlan 3
            data folder or one of its <code>Backups/&lt;stamp&gt;</code> folders ready.
          </li>
          <li>
            In <strong>Settings → Import</strong>, select <strong>NotePlan</strong> under{' '}
            <strong>Note apps</strong>.
          </li>
          <li>
            In <strong>Import from NotePlan</strong>, click <strong>Choose folder…</strong>. Select
            the folder that contains <code>Calendar/</code>, <code>Notes/</code>, and{' '}
            <code>@Archive/</code>, not an individual file. On macOS, the picker starts at the
            NotePlan data location by default. If you only want regular notes, select the{' '}
            <code>Notes/</code> folder itself.
          </li>
          <li>
            Click <strong>Start import</strong>. In <strong>Import complete</strong>, check for
            skipped or failed items, then click <strong>Done</strong>.
          </li>
        </ol>
        <NotePlanFolderIllustration />
      </>
    )
  },
  {
    id: 'find-your-notes-and-tasks',
    title: 'Find your notes and tasks',
    content: (
      <>
        <p>In this example, Maya checks her Lisbon plan in three places:</p>
        <ul className="list-disc space-y-2 ps-5">
          <li>
            <strong>Journal:</strong> Open December 27, 2026 for <code>Calendar/20261227.txt</code>.
            If that day already has text, the importer appends the new text under{' '}
            <strong>Imported from NotePlan</strong> instead of replacing the entry.
          </li>
          <li>
            <strong>Notes:</strong> Open <strong>Lisbon Itinerary</strong> in{' '}
            <code>NotePlan/Trips/</code>. Weekly and other period notes go to{' '}
            <code>NotePlan/Calendar/</code>, and archived notes go to <code>NotePlan/Archive/</code>
            . The importer does not create calendar events from these files.
          </li>
          <li>
            <strong>Tasks:</strong> Look in the <strong>Inbox</strong> project, not the capture
            Inbox. The <code>*</code> task lines become tasks tied to their source note or Journal
            entry. Completed tasks stay completed and cancelled ones are archived.{' '}
            <code>&gt;YYYY-MM-DD</code> sets a due date, and <code>@done(YYYY-MM-DD)</code> records
            the completion date of a completed task. The <code>+</code> line stays a plain checkbox.
          </li>
        </ul>
        <NotePlanDestinationsIllustration />
      </>
    )
  },
  {
    id: 'check-before-importing-again',
    title: 'Check before importing again',
    content: (
      <p>
        An import adds content without deduplicating previous runs. Check any skipped or failed
        items before retrying the same folder. The importer skips system folders such as{' '}
        <code>Filters/</code> and <code>@Templates/</code>. The first level-one heading becomes the
        title of a regular note, but check that any links you rely on open the right notes before
        moving on.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/write-a-daily-journal-entry">Write a daily journal entry</Link>
        </li>
        <li>
          <Link to="/features/organize-notes-in-nested-folders">
            Organize notes in nested folders
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/import#importing-from-noteplan`}>
            NotePlan importer reference
          </a>
        </li>
      </ul>
    )
  }
]

function subscribeToViewport(update: () => void) {
  window.addEventListener('scroll', update, { passive: true })
  window.addEventListener('resize', update, { passive: true })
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
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function ImportFromNotePlanPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  useEffect(() => {
    const section = sections.find(({ id }) => window.location.hash === `#${id}`)
    const target = section && document.getElementById(section.id)
    if (target) scrollToLandingTarget(target, { immediate: true })
  }, [])

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="importFromNotePlan" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from NotePlan</h1>
          <p>
            Bring a NotePlan folder into MemryNote on desktop, then find your notes, dated Journal
            entries, and tasks.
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
