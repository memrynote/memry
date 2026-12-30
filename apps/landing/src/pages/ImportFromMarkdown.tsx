import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import {
  MarkdownImportSource,
  MarkdownImportDestinations
} from '@/v2/pages/guides/MarkdownImportIllustration'

const sections = [
  {
    id: 'choose-files-or-a-folder',
    title: 'Choose files or a folder',
    content: (
      <>
        <p className="mb-4">
          Open the destination vault in MemryNote on Mac, Windows or Linux. Import creates new notes
          in this vault. If you want to work with an existing folder in place instead, use{' '}
          <Link to="/features/open-an-existing-folder-as-a-vault">Open folder as vault</Link>.
        </p>
        <ol>
          <li>
            Open <strong>Settings → Import</strong> and select <strong>Markdown</strong>.
          </li>
          <li>
            In <strong>Import from Markdown</strong>, click <strong>Choose file…</strong> for one or
            more <code>.md</code> or <code>.markdown</code> files. Click{' '}
            <strong>Choose folder…</strong> to keep nested note folders. If your notes reference
            shared media, pick the common parent of both the notes and the media.
          </li>
          <li>
            Click <strong>Start import</strong>. In <strong>Import complete</strong>, check what was
            imported, including any attachments, skips or failures, then click <strong>Done</strong>
            .
          </li>
        </ol>
        <MarkdownImportSource />
      </>
    )
  },
  {
    id: 'check-the-imported-notes',
    title: 'Check the imported notes',
    content: (
      <>
        <p className="mb-4">
          Individual files appear directly under <code>Markdown/</code>. A folder import keeps note
          paths relative to the folder you picked. In this example, select{' '}
          <strong>Studio North handoff</strong>, then find <strong>Winter issue</strong> under{' '}
          <code>Markdown/Notes/</code> in the sidebar. Its YAML <code>title</code> sets the note
          name and its <code>tags</code> become note tags.
        </p>
        <p>
          Open the note and check that the red proof appears inline. The importer copies the
          referenced image as an attachment and rewrites its reference. Picking only{' '}
          <code>Notes/Winter issue.md</code> leaves the sibling <code>Images/</code> folder out of
          scope. A file beside the selected note or in a subfolder can still come across if
          referenced. Unreferenced files are not copied.
        </p>
        <MarkdownImportDestinations />
      </>
    )
  },
  {
    id: 'check-note-links',
    title: 'Check note links separately',
    content: (
      <p>
        The importer keeps <code>[[East Quay Library]]</code> as written. A relative link to{' '}
        <code>East Quay Library.markdown</code> stays a plain link, not an attachment or a rewritten
        link to the imported note. Check each destination before relying on it.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/open-an-existing-folder-as-a-vault">
            Open an existing folder as a vault
          </Link>
        </li>
        <li>
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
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

export function ImportFromMarkdownPage() {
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
      <PageHead page="importFromMarkdown" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Markdown</h1>
          <p>
            Copy Markdown notes into your current vault. Pick the parent folder when notes and their
            attachments live in different subfolders.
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
