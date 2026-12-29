import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { FileText, LayoutGrid } from 'lucide-react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const cards = [
  ['Checkout review', 'Can a ferry rider tell whether to wait?'],
  ['Counter interviews', 'Jo writes the collection time on the fold.'],
  ['Payment states', 'Keep the price visible while the bank answers.'],
  ['Receipt copy', 'Show pickup time before the order number.'],
  ['Pilot letters', 'Keep the invite focused on the counter test.']
]

function CanvasIllustration() {
  return (
    <figure className="my-6">
      <div
        aria-hidden="true"
        className="overflow-hidden rounded-xl border border-[var(--v2-tile)] bg-[var(--v2-sheet)] text-sm text-[var(--v2-ink)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--v2-tile)] px-3 py-2 sm:px-4">
          <strong>Harbor Beta</strong>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--v2-ink-soft)] px-2.5 py-1.5 font-medium">
            <LayoutGrid className="size-3.5" /> Suggest groups
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 bg-[var(--v2-paper-sunk)] bg-[radial-gradient(var(--v2-tile)_1px,transparent_1px)] bg-[size:12px_12px] p-3 sm:grid-cols-3 sm:gap-4 sm:p-5">
          {cards.map(([title, excerpt]) => (
            <div
              key={title}
              className="min-w-0 rounded-lg border border-[var(--v2-tile)] bg-[var(--v2-sheet)] p-2.5 leading-snug sm:p-3 sm:even:translate-y-2"
            >
              <div className="mb-1 flex items-start gap-1.5 font-semibold">
                <FileText className="mt-0.5 size-3.5 shrink-0" />
                <span>{title}</span>
              </div>
              <span className="text-xs text-[var(--v2-ink-soft)]">{excerpt}</span>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="mt-2 text-sm">
        <strong>Illustration · synthetic data.</strong> Five ungrouped Harbor Beta note cards, with
        Suggest groups in the top-right toolbar.
      </figcaption>
    </figure>
  )
}

const sections = [
  {
    id: 'prepare-the-canvas',
    title: 'Prepare the canvas',
    content: (
      <>
        <ol>
          <li>
            In the desktop app, open <strong>Settings → AI &amp; Agents</strong> and turn on{' '}
            <strong>Enable AI Features</strong>. On the <strong>Models</strong> tab, check{' '}
            <strong>Search embeddings</strong> under <strong>On-device models</strong>. If the
            EmbeddingGemma 2 text model isn’t installed, choose{' '}
            <strong>Download &amp; Load Model</strong>. Let MemryNote finish indexing your notes.
            The local model isn’t supported on Intel Macs.
          </li>
          <li>
            Open an editable canvas in its own tab. Leave the cards unselected to compare the whole
            board, or select the note cards you want to compare. A selection of two note cards
            limits the scope to those cards, but falls short of the three-note minimum.
          </li>
          <li>
            Include 3 to 300 distinct notes in the board or selection. Task, event, file, and
            project cards don’t count. Click <strong>Suggest groups</strong> at the top right.
          </li>
        </ol>
        <p>
          Grouping compares embeddings already stored on this device. It doesn’t run the model again
          or send your notes to a provider.
        </p>
        <CanvasIllustration />
      </>
    )
  },
  {
    id: 'review-suggested-groups',
    title: 'Review groups before creating frames',
    content: (
      <>
        <ol start={4}>
          <li>
            If <strong>Suggested groups</strong> opens, check which notes are listed under each
            name. Rename the groups you want to keep and uncheck any you want to skip. On Maya’s
            Harbor Beta board, she can check whether checkout testing and counter research belong in
            separate frames.
          </li>
          <li>
            Click the button that shows how many frames you’ll create, such as{' '}
            <strong>Create 1 frame</strong>. Only checked groups turn into named frames, and their
            note cards move into them. Choose <strong>Discard</strong> to leave the canvas as it
            was.
          </li>
        </ol>
        <p>
          If you see <strong>No clear groups found among these notes.</strong>, try a different
          selection. Notes without embeddings are left out. If you just added or edited them, wait
          for indexing and try again.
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
          <Link to="/features/organize-cards-into-sections">
            Organize cards into sections manually
          </Link>
        </li>
        <li>
          <Link to="/features/add-vault-items-to-a-canvas">Add vault items to a canvas</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/ai/embeddings-search#suggest-groups-on-a-canvas`}>
            Set up local embeddings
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
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function GroupCardsBySimilarityPage() {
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
      <PageHead page="groupCardsBySimilarity" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Group cards by similarity</h1>
          <p>
            Find related note cards on a desktop canvas and turn the groups you keep into frames.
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
