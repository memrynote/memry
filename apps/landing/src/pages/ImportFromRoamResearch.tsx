import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { RoamImportIllustration } from '@/v2/pages/guides/RoamImportIllustration'

const sections = [
  {
    id: 'export-the-graph',
    title: 'Export the graph as JSON',
    content: (
      <>
        <p className="mb-4">
          In Roam Research, choose <strong>Export All → JSON</strong>. Save the graph export
          locally. If the download is an archive, extract the <code>.json</code> file first.
          MemryNote imports the file on desktop without connecting to your Roam account.
        </p>
        <p>
          Each file must contain a JSON array of pages, not a single page object or a wrapper
          object. A page has a <code>title</code> and can have a <code>children</code> array. Each
          block has a <code>uid</code> and <code>string</code>, and can nest more blocks in its own{' '}
          <code>children</code>.
        </p>
      </>
    )
  },
  {
    id: 'import-the-graph',
    title: 'Import the graph',
    content: (
      <>
        <ol>
          <li>
            In the destination vault, open <strong>Settings → Import</strong> and click{' '}
            <strong>Import</strong> next to <strong>Roam</strong>.
          </li>
          <li>
            Click <strong>Choose file…</strong> and select one or more local graph{' '}
            <code>.json</code> files. In the example, Maya selects <code>studio-north.json</code>.
          </li>
          <li>
            Click <strong>Start import</strong>. Check <strong>Import complete</strong> for failed
            or skipped items, then click <strong>Done</strong>.
          </li>
        </ol>
        <RoamImportIllustration frame="source" />
      </>
    )
  },
  {
    id: 'check-the-imported-outline',
    title: 'Check the imported outline',
    content: (
      <>
        <p className="mb-4">
          In <strong>Collections</strong>, expand <strong>Roam</strong> and open an imported note.
          Each page becomes a note, and slashes in its title become folders. For example,{' '}
          <code>Studio North/Proofs/Print handoff</code> becomes <strong>Print handoff</strong>{' '}
          under <code>Roam/Studio North/Proofs/</code>. Check that the proof decision and checkbox
          items still sit under their parent bullet.
        </p>
        <RoamImportIllustration frame="outline" />
        <p>
          Roam TODO and DONE markers become unchecked and checked lines. Eligible lines also become
          open and completed tasks linked back to the imported note. Find them in the project set as
          your default in <strong>Settings → Tasks</strong>, or in the task Inbox if you haven’t set
          one. If MemryNote can’t create a task, its line stays a checkbox in the note.
        </p>
      </>
    )
  },
  {
    id: 'what-changes',
    title: 'What changes during import',
    content: (
      <ul>
        <li>
          A Roam daily page becomes a regular note with a title like <code>2024-03-05</code> under{' '}
          <strong>Roam</strong>, not a Journal entry.
        </li>
        <li>
          A resolved block reference becomes a page link and quoted text, not a link to the original
          block. Check any generated links you rely on.
        </li>
        <li>Hosted attachments stay inline; MemryNote does not download them into the vault.</li>
        <li>Importing the same export again can create duplicate notes.</li>
      </ul>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href="https://docs.memrynote.com/user-guide/import#importing-from-roam-research">
            Roam Research import reference
          </a>
        </li>
        <li>
          <a href="https://docs.memrynote.com/user-guide/import#checklists-become-tasks">
            How imported checklists become tasks
          </a>
        </li>
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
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

export function ImportFromRoamResearchPage() {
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
      <PageHead page="importFromRoamResearch" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Roam Research</h1>
          <p>
            Bring a Roam graph into your desktop vault as notes with nested outlines and linked
            checklist tasks.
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
