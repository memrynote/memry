import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const latex = String.raw`w=180+2\cdot3=186\,\mathrm{mm},\quad h=118+2\cdot3=124\,\mathrm{mm}`

const sections = [
  {
    id: 'insert-an-equation',
    title: 'Insert an equation block',
    content: (
      <>
        <p>
          For Studio North’s Winter Issue, Maya needs to show Lea how much artwork extends beyond
          the 180 × 118 mm trim. Add 3 mm of red on each edge so it runs all the way to the cut.
        </p>
        <ol>
          <li>Open an editable note in the desktop app. Start a blank line in the note body.</li>
          <li>
            Type <kbd>/math</kbd> and choose <strong>Equation</strong>. The new block says{' '}
            <strong>Add an equation</strong>.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'write-the-latex',
    title: 'Enter the LaTeX source',
    content: (
      <>
        <ol start={3}>
          <li>
            Click <strong>Add an equation</strong> to open the <strong>LaTeX source</strong> box.
          </li>
          <li>Paste the formula below, without dollar signs.</li>
        </ol>
        <pre className="whitespace-pre-wrap break-words" dir="ltr">
          <code>{latex}</code>
        </pre>
        <p>
          The letters <code>w</code> and <code>h</code> stand for width and height. The command{' '}
          <code>\cdot</code> prints a multiplication dot. Each dimension gets <code>2\cdot3</code>{' '}
          because it has two opposite edges.
        </p>
        <a href="/guides/write-equations-in-latex/source.webp" className="block cursor-zoom-in">
          <img
            src="/guides/write-equations-in-latex/source.webp"
            width="500"
            height="242"
            alt="The LaTeX source box shows the width and height calculations below the live formula preview."
          />
        </a>
      </>
    )
  },
  {
    id: 'check-the-result',
    title: 'Check the rendered equation',
    content: (
      <>
        <ol start={5}>
          <li>
            Press <kbd>Esc</kbd> to close the source box. The typeset equation sits on its own line
            in the note.
          </li>
          <li>
            Check that the artwork measures <strong>186 mm wide × 124 mm high</strong> including
            bleed. Keep the trim size beside the equation so Lea can check both on the proof.
          </li>
        </ol>
        <a href="/guides/write-equations-in-latex/result.webp" className="block cursor-zoom-in">
          <img
            src="/guides/write-equations-in-latex/result.webp"
            width="680"
            height="660"
            alt="Winter issue shows the rendered width of 186 mm and height of 124 mm below the trim and bleed notes."
          />
        </a>
        <p>
          If the block shows an error, click it to reopen the source. Check the braces and command
          spelling, then press <kbd>Esc</kbd> again. MemryNote formats the equation. It does not
          calculate or check the numbers for you.
        </p>
      </>
    )
  },
  {
    id: 'reuse-the-source',
    title: 'Reuse the source in Markdown',
    content: (
      <>
        <p>
          The Markdown file stores the editable LaTeX, not an image. When writing directly in
          Markdown, put the opening and closing <code>$$</code> on their own lines, with the formula
          between them.
        </p>
        <p>
          Keep a blank line before and after the block. Putting the formula and both pairs of{' '}
          <code>$$</code> on one line leaves it as plain text in MemryNote.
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
          <Link to="/features/build-a-diagram">Build a diagram</Link>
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

export function WriteEquationsInLatexPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="writeEquationsInLatex" />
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
            <h1>Write equations in LaTeX</h1>
            <p>
              Put a typeset equation on its own line in a desktop note and keep the LaTeX editable.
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
