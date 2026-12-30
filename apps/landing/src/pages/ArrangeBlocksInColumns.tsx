import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/arrange-blocks-in-columns'

const sections = [
  {
    id: 'insert-columns',
    title: 'Start with empty columns',
    content: (
      <>
        <ol>
          <li>
            Open an editable note in the desktop app. In <strong>Winter issue</strong>, Maya starts
            a blank line beneath the opening paragraph so Lea can read the layout decision before
            the print checks.
          </li>
          <li>
            Type <kbd>/2 columns</kbd> and choose <strong>2 columns</strong>. Two empty columns
            appear side by side, with the cursor in the first. Type there, then click in the second
            column to add its own blocks.
          </li>
        </ol>
        <a href={`${media}/menu.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/menu.webp`}
            width="845"
            height="605"
            alt="The 2 columns command is selected in the slash menu beneath the opening paragraph of Winter issue."
          />
        </a>
        <p>
          Use <kbd>/3 columns</kbd>, <kbd>/4 columns</kbd> or <kbd>/5 columns</kbd> when you need
          more groups. The columns replace the blank line, so you can keep a heading or introduction
          just above them.
        </p>
      </>
    )
  },
  {
    id: 'arrange-existing-blocks',
    title: 'Put existing blocks side by side',
    content: (
      <>
        <p className="mb-3">
          Already written both blocks? Drag one beside the other instead of inserting an empty
          layout first.
        </p>
        <ol>
          <li>
            Hover over the block you want to move to reveal its six-dot handle in the left margin.
            In <strong>Winter issue</strong>, grab the handle beside the first paper-proof check,
            which gives the trim and bleed measurements.
          </li>
          <li>
            Drag that block to the right edge of the paragraph with the bench-photo decision. Drop
            when the vertical insertion line appears. A horizontal line would put the blocks above
            or below each other.
          </li>
        </ol>
        <a href={`${media}/drop.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/drop.webp`}
            width="845"
            height="605"
            alt="A vertical drop line beside the East Quay Library paragraph shows where the first paper-proof check will go."
          />
        </a>
        <p>
          The layout decision stays on the left and the first check moves to the right. Add the
          remaining checks below it in the same column. These are still blocks in the same note, not
          table cells.
        </p>
      </>
    )
  },
  {
    id: 'resize-columns',
    title: 'Resize and check the layout',
    content: (
      <>
        <ol>
          <li>
            Drag the divider between the columns toward the left to give the paper-proof list more
            room. Lea can scan the trim, credit and code checks without widening the whole note.
          </li>
          <li>
            Close and reopen the note. Check that the decision and checklist are still side by side
            at the widths you set.
          </li>
        </ol>
        <a href={`${media}/saved.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/saved.webp`}
            width="845"
            height="605"
            alt="The reopened Winter issue note has the red layout decision on the left and a wider paper-proof list on the right."
          />
        </a>
        <p className="mb-3">
          If you remove the last block from a column, the empty column goes away. When only one
          column remains, its blocks return to the normal flow of the note.
        </p>
        <p>
          These drag steps are for desktop. On a narrow iPhone screen, the note shows the columns
          one below the other rather than squeezing them side by side.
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
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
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

export function ArrangeBlocksInColumnsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="arrangeBlocksInColumns" />
      <div className="v2-root" data-v2-theme={theme}>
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
            <h1>Arrange blocks in columns</h1>
            <p>
              Put related blocks side by side in a desktop note. In Studio North’s Winter issue,
              Maya keeps the layout decision next to the paper-proof checks Lea needs before signing
              off.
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
