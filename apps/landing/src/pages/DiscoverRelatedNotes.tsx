import '@/v2/v2.css'
import { ChevronDown, FileText, Library, Network, Ruler } from 'lucide-react'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  { id: 'get-notes-ready', title: 'Get notes ready for suggestions' },
  { id: 'open-a-similar-note', title: 'Open a similar note' },
  { id: 'if-the-section-is-missing', title: 'If the section is missing' },
  { id: 'related-guides', title: 'Related guides' }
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

function SimilarNotesIllustration() {
  const windowStyle = 'rounded-lg border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-sm'
  const toolbarStyle = 'border-b border-[var(--v2-rule)] px-3 py-2 text-xs font-semibold'

  return (
    <figure className="my-6 rounded-xl border border-[var(--v2-rule)] bg-[var(--v2-paper-sunk)] p-3 sm:p-5">
      <figcaption className="mb-4 text-sm">
        <strong className="mb-1 block">Illustration · synthetic data</strong>
        The first panel shows an example suggestion below Design Principles. The second shows East
        Quay Library open with its picture order and a reminder to confirm the photo release. The
        pairing is illustrative, not a result from a real index.
      </figcaption>
      <div className="grid gap-3 min-[1200px]:grid-cols-2" aria-hidden="true">
        <div className={windowStyle}>
          <div className={toolbarStyle}>01 / Find a suggestion</div>
          <div className="p-3">
            <div className="text-xs">Studio North / Design Principles</div>
            <div className="my-2 flex items-center gap-2 text-base font-semibold">
              <Ruler size={17} className="shrink-0" /> Design Principles
            </div>
            <p>
              Keep captions visible without hover. Let type double before the navigation stacks.
            </p>
            <div className="mt-3 border-t border-[var(--v2-rule)] pt-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <ChevronDown size={13} /> <Network size={14} /> 1 similar note
              </div>
              <div className="mt-2 flex items-center gap-2 rounded-md bg-[var(--v2-paper-sunk)] px-2 py-1.5 font-semibold">
                <Library size={16} className="shrink-0" /> East Quay Library
              </div>
            </div>
          </div>
        </div>
        <div className={windowStyle}>
          <div className={toolbarStyle}>02 / Open the suggested note</div>
          <div className="p-3">
            <div className="text-xs">Studio North / East Quay Library</div>
            <div className="my-2 flex items-center gap-2 text-base font-semibold">
              <Library size={17} className="shrink-0" /> East Quay Library
            </div>
            <div className="flex items-center gap-2 font-semibold">
              <FileText size={15} /> Picture order
            </div>
            <div className="mt-1">Bus stop steps, ground plan, then the window bench.</div>
            <div className="mt-3 border-s-2 border-[var(--v2-rule-strong)] ps-2">
              <strong>Hold the first picture</strong> until Lea Park confirms the release.
            </div>
          </div>
        </div>
      </div>
    </figure>
  )
}

export function DiscoverRelatedNotesPage() {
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
      <PageHead page="discoverRelatedNotes" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Discover related notes</h1>
          <p>Find and open notes that cover similar ground, even when you haven’t linked them.</p>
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
          <section id="get-notes-ready">
            <h2>Get notes ready for suggestions</h2>
            <ol>
              <li>
                Open a vault in the desktop app. In <strong>Settings → AI &amp; Agents</strong>,
                turn on <strong>Enable AI Features</strong>.
              </li>
              <li>
                Open <strong>Models</strong> and find <strong>Search embeddings</strong>. If the
                model is missing, choose <strong>Download &amp; Load Model</strong>. The initial
                download needs an internet connection.
              </li>
              <li>
                Give MemryNote time to index the notes you want to compare. Downloading the model
                doesn’t mean those notes have been indexed yet.
              </li>
            </ol>
          </section>
          <section id="open-a-similar-note">
            <h2>Open a similar note</h2>
            <ol>
              <li>Open a note and scroll past any backlinks and outgoing links at the bottom.</li>
              <li>
                Look for a section labeled with a count, such as <strong>1 similar note</strong>.
                Expand it if it’s collapsed.
              </li>
              <li>
                Click a suggestion to open that note. In the illustration, Maya opens{' '}
                <strong>East Quay Library</strong> from <strong>Design Principles</strong> to
                compare a case study with her design rules. Opening the suggestion doesn’t add a
                link.
              </li>
            </ol>
            <SimilarNotesIllustration />
            <p>
              Backlinks show notes that already link to this one. Similar notes compares vectors
              (numeric representations of note content) stored on this device. The model creates
              them during indexing; opening the section doesn’t run the model or need internet
              access.
            </p>
          </section>
          <section id="if-the-section-is-missing">
            <h2>If the section is missing</h2>
            <p className="mb-4">
              The section lists up to five matches. It leaves out the current note and notes already
              linked in either direction. It stays hidden if AI is off, the current note is too
              short or hasn’t been indexed, or no indexed candidate is similar enough.
            </p>
            <p>
              To keep a connection, hover over or focus the suggestion in an editable note. Choose{' '}
              <strong>Link from this note</strong>. MemryNote adds a wiki-link at the end of the
              current note. Once the link is saved, the other note no longer qualifies as a
              suggestion.
            </p>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <Link to="/features/link-two-notes">Link two notes</Link>
              </li>
              <li>
                <Link to="/features/find-notes-that-link-to-this-note">
                  Find notes that link to this note
                </Link>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/ai/embeddings-search#enabling`}>
                  Set up local embeddings
                </a>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/search#semantic-search`}>Search by meaning</a>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
