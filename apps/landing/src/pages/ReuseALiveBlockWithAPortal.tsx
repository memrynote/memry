import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaPath = '/guides/reuse-a-live-block-with-a-portal'

const sections = [
  {
    id: 'insert-a-block',
    title: 'Insert a block from another note',
    content: (
      <>
        <p>
          Start with two notes in the same vault in the desktop app. Maya keeps the photo decision
          in <strong>East Quay Library</strong> and needs it beside the print specs in{' '}
          <strong>Winter issue</strong>. Lea can check which photo goes on the proof without looking
          up the library note.
        </p>
        <ol>
          <li>
            Open <strong>Winter issue</strong>. On a blank line above the print specs, type{' '}
            <kbd>((</kbd>. You can also type <kbd>/</kbd> and choose <strong>Portal</strong>.
          </li>
          <li>
            Type <strong>empty bench</strong>. Under <strong>Blocks</strong>, find the paragraph
            from <strong>East Quay Library</strong>. Check the note name if several blocks match.
          </li>
          <li>
            Highlight the row and press <kbd>Enter</kbd>. The paragraph appears in place. A row
            under <strong>Notes</strong> would show the whole note instead.
          </li>
        </ol>
        <a href={`${mediaPath}/picker.webp`} className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet={`${mediaPath}/picker-mobile.webp`}
              width="376"
              height="268"
            />
            <img
              src={`${mediaPath}/picker.webp`}
              width="700"
              height="625"
              alt="The portal picker shows the empty bench search, with a block from East Quay Library selected above the whole-note results."
            />
          </picture>
        </a>
        <p>
          A block portal starts folded. If the block has child blocks, open its chevron to see them.
          Maya’s paragraph has no children.
        </p>
      </>
    )
  },
  {
    id: 'edit-the-live-source',
    title: 'Edit the same text in either note',
    content: (
      <>
        <ol start={4}>
          <li>
            Click inside the portal. In its toolbar, click <strong>More (⋯)</strong> and choose{' '}
            <strong>Open East Quay Library beside</strong> to see the source in a split pane.
          </li>
          <li>
            In the source note, change the last sentence to “Use the empty bench for the magazine
            proof.” The portal shows the new sentence without another paste.
          </li>
          <li>
            In the portal, add “Leave room for type.” to the same paragraph. The new words appear in{' '}
            <strong>East Quay Library</strong> too.
          </li>
        </ol>
        <a href={`${mediaPath}/live-edit.webp`} className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet={`${mediaPath}/live-edit-mobile.webp`}
              width="579"
              height="127"
            />
            <img
              src={`${mediaPath}/live-edit.webp`}
              width="1368"
              height="632"
              alt="Winter issue shows a portal from East Quay Library with the updated direction to use the empty bench and leave room for type."
            />
          </picture>
        </a>
        <p>
          The paragraph still belongs to <strong>East Quay Library</strong>. Edit outside the portal
          to change only <strong>Winter issue</strong>. If the source note is locked, you can read
          the paragraph in the portal but can’t edit it there.
        </p>
      </>
    )
  },
  {
    id: 'keep-a-live-portal-or-a-copy',
    title: 'Choose a live portal or a copy',
    content: (
      <ul>
        <li>
          Already looking at the source block? Open its side menu using the block handle and choose{' '}
          <strong>Copy as portal</strong>. In the other note, press <kbd>⌘</kbd> + <kbd>V</kbd> on
          Mac or <kbd>Ctrl</kbd> + <kbd>V</kbd> on Windows and Linux. The pasted block stays live.
        </li>
        <li>
          Need wording you can change independently? In the portal’s <strong>More (⋯)</strong> menu,
          choose <strong>Copy contents</strong>. It copies the visible contents as Markdown. The
          pasted text won’t update when the source changes.
        </li>
        <li>
          Done with the reference? Choose <strong>Remove portal</strong> from the same menu. That
          removes it from your note without deleting the source paragraph.
        </li>
      </ul>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/portals`}>Show more or less of a portal</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>
            Link to a note without showing its text
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/read-only-locks`}>
            Lock a source note against edits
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

export function ReuseALiveBlockWithAPortalPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="reuseALiveBlockWithAPortal" />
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
          <h1>Reuse a live block with a portal</h1>
          <p>
            Show part of one note inside another on desktop. A portal displays the original block,
            so changes you make in either place update the same text.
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
