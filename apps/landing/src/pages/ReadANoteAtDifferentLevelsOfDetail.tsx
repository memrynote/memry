import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

function GuideShot({
  file,
  height,
  alt
}: {
  file: 'fold-control' | 'brief' | 'brief-open-paragraph'
  height: number
  alt: string
}) {
  const src = `/guides/read-a-note-at-different-levels-of-detail/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width={912} height={height} alt={alt} />
    </a>
  )
}

const sections = [
  {
    id: 'fold-a-long-note',
    title: 'Fold a long note',
    content: (
      <>
        <ol>
          <li>
            Open an English note with more than 150 words in the desktop app. Short notes do not
            show the fold control.
          </li>
          <li>
            Find the three descending lines in the note’s top bar. Hover over or focus the control
            to see <strong>Fold note</strong> and the word count. Click the control to switch to{' '}
            <strong>Brief</strong>. A level picker appears at the bottom of the note.
          </li>
        </ol>
        <GuideShot
          file="fold-control"
          height={478}
          alt="Winter issue is open in Full. The three-line control displays Fold note and the count of 201 words."
        />
        <p>
          In <strong>Winter issue</strong>, Maya skims the print proof before showing it to Lea.
          Brief keeps sentences from the original note, including the decision to keep the red
          layout. It does not rewrite the note or need an agent, and it works offline.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-level',
    title: 'Choose the level you need',
    content: (
      <>
        <ol start={3}>
          <li>Choose a level in the picker at the bottom of the folded note.</li>
        </ol>
        <ul>
          <li>
            <strong>Full</strong> shows the original note, ready to edit.
          </li>
          <li>
            <strong>Brief</strong> keeps selected sentences in your own words.
          </li>
        </ul>
        <p>
          Brief is read-only. The other three levels are dimmed with AI off. You can switch between
          Full and Brief without enabling them.
        </p>
        <GuideShot
          file="brief"
          height={744}
          alt="Brief shows one sentence under Paper proof checks. The picker lists all five levels. Key, Takeaway, and Topic are dimmed with AI off."
        />
        <p>
          On Mac, the default shortcuts are <kbd>⌥⌘1</kbd> for Full and <kbd>⌥⌘2</kbd> for Brief.
          Use the picker if you’ve reassigned a shortcut.
        </p>
      </>
    )
  },
  {
    id: 'open-the-original-detail',
    title: 'Open just the detail you need',
    content: (
      <>
        <ol start={4}>
          <li>
            In <strong>Brief</strong>, click the print-check paragraph to read its full wording in
            place. In Maya’s note, check the 180 × 118 mm trim and the 3 mm bleed. Click the
            paragraph again to fold it.
          </li>
          <li>
            To see the whole note again, choose <strong>Full</strong> in the picker or click the
            fold control in the top bar. Nothing was removed from the note.
          </li>
        </ol>
        <GuideShot
          file="brief-open-paragraph"
          height={744}
          alt="Brief stays selected. Only the Paper proof checks paragraph expands, revealing the 180 × 118 mm trim and 3 mm bleed."
        />
        <p>
          If you need to check a table, image, code block, or callout, return to Full. Those blocks
          are not summarized.
        </p>
      </>
    )
  },
  {
    id: 'turn-on-agent-written-levels',
    title: 'Turn on agent-written levels',
    content: (
      <>
        <p>
          <strong>Key</strong>, <strong>Takeaway</strong>, and <strong>Topic</strong> need a
          connected agent. In <strong>Settings → AI &amp; Agents</strong>, turn on{' '}
          <strong>Enable AI Features</strong> if it’s off, then turn on{' '}
          <strong>Summarize long notes</strong>. Under <strong>Providers</strong>, check that your{' '}
          <strong>Default agent</strong> is available.
        </p>
        <p>
          <strong>Key</strong> gives the point and reason for each paragraph.{' '}
          <strong>Takeaway</strong> gives one line per paragraph. <strong>Topic</strong> groups the
          note into section cards. If a level is dimmed, check the message above the picker. You can
          keep reading in Brief without a connected agent.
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
          <a href={`${DOCS_URL}/user-guide/notes/folding`}>Folding shortcuts and limits</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/ai/agent-backends`}>Choose an agent provider</a>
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

export function ReadANoteAtDifferentLevelsOfDetailPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="readANoteAtDifferentLevelsOfDetail" />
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
          <h1>Read a note at different levels of detail</h1>
          <p>
            Skim a long note in MemryNote on desktop, then open just the paragraph you need without
            changing the original.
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
