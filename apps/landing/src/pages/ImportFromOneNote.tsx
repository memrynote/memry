import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { OneNoteSectionSelection, OneNoteImportedNote } from '@/v2/pages/guides/OneNoteIllustration'

const sections = [
  {
    id: 'sign-in-and-choose-sections',
    title: 'Sign in and choose sections',
    content: (
      <>
        <p className="mb-4">
          <strong>Before you start:</strong> Use MemryNote on desktop, an internet connection, and a
          Microsoft account with access to the notebook. OneNote only appears in the import list if
          the app is configured with an Azure public-client application ID. If it’s missing, see the{' '}
          <a href="https://docs.memrynote.com/user-guide/import#importing-from-onenote">
            OneNote setup requirements
          </a>
          .
        </p>
        <ol>
          <li>
            Open the destination vault. In <strong>Settings → Import</strong>, select{' '}
            <strong>OneNote</strong> under <strong>Note apps</strong>.
          </li>
          <li>
            If you’re not already connected, click <strong>Sign in with Microsoft</strong> and
            complete sign-in and consent in your browser. Return to MemryNote. It loads notebooks
            through Microsoft Graph, not from a local export file. A saved sign-in still needs an
            internet connection to load notebooks and pages.
          </li>
          <li>
            All available sections are selected by default. Click <strong>Clear selection</strong>,
            then select the sections you want. Maya selects <strong>Press checks</strong> in{' '}
            <strong>Studio North → Winter Issue</strong>.
          </li>
          <li>
            Leave <strong>Skip previously imported pages</strong> checked to skip pages already
            imported into this vault. Turn on <strong>Import incompatible attachments</strong> only
            if you want additional supported file types, such as presentations, saved as file blocks
            rather than inline previews.
          </li>
          <li>
            Click <strong>Start import</strong>. Review the <strong>Import complete</strong> summary
            for any skips or failures, then click <strong>Done</strong>.
          </li>
        </ol>
        <OneNoteSectionSelection />
      </>
    )
  },
  {
    id: 'open-the-imported-pages',
    title: 'Open the imported pages',
    content: (
      <>
        <p>
          In <strong>Collections</strong>, open <strong>OneNote</strong>, then the notebook, any
          section groups, and the selected section. Each page becomes a Markdown note and keeps its
          created and modified timestamps when available. A parent page and its subpages share a
          folder named after the parent. In the example, open <strong>Margin readings</strong> in
          the <strong>Press proof</strong> folder and check the converted table.
        </p>
        <OneNoteImportedNote />
        <p>
          Lists and tables convert to Markdown, and supported images and files become vault
          attachments. OneNote-internal links become plain text. Executables and attachments over
          100 MB are skipped. Large imports can pause if Microsoft Graph limits requests.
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
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
        </li>
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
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

export function ImportFromOneNotePage() {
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
      <PageHead page="importFromOneNote" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from OneNote</h1>
          <p>
            Choose which OneNote sections to bring into your MemryNote vault. In this example, Maya
            brings over the Winter Issue press checks without importing the budget.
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
