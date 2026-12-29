import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const illustrations = {
  'fill-from-note': {
    height: 962,
    compactHeight: 934,
    alt: 'Jonas Weber’s note shows an empty Role field in the Person group. The sparkles button’s tooltip reads Fill from note.'
  },
  'review-suggestion': {
    height: 974,
    compactHeight: 998,
    alt: 'An unsaved Role suggestion reads Founding architect. The note highlights its source sentence. Email and Phone read Not in the note.'
  }
}

function FieldFillIllustration({ frame }: { frame: keyof typeof illustrations }) {
  const { height, compactHeight, alt } = illustrations[frame]
  const base = `/guides/suggest-tag-field-values-with-ai/${frame}`
  return (
    <figure className="my-6">
      <a href={`${base}.webp`} className="block cursor-zoom-in">
        <picture className="block">
          <source
            media="(max-width: 679px)"
            srcSet={`${base}-compact.webp`}
            width="712"
            height={compactHeight}
          />
          <img src={`${base}.webp`} width="1328" height={height} alt={alt} className="!my-0" />
        </picture>
      </a>
      <figcaption className="mt-2 text-sm">Illustration · synthetic data</figcaption>
    </figure>
  )
}

const sections = [
  {
    id: 'ask-for-suggestions',
    title: 'Ask for suggestions',
    content: (
      <>
        <p>
          In the desktop app, open <strong>Settings → AI &amp; Agents</strong> and turn on{' '}
          <strong>Enable AI Features</strong>. On the <strong>Models</strong> tab, find{' '}
          <strong>Inline editing</strong>, turn on <strong>Enabled</strong>, and set a{' '}
          <strong>Provider</strong> and <strong>Model</strong>. OpenAI, Anthropic, and Google Gemini
          require an <strong>API Key</strong>. A custom provider requires a{' '}
          <strong>Base URL</strong> and an API key if its endpoint asks for one. See the{' '}
          <a href={`${DOCS_URL}/user-guide/ai/provider-setup`}>inline AI setup guide</a> for other
          options. The local search model does not fill these fields.
        </p>
        <p className="mt-4">
          Before using <strong>Fill from note</strong>, check which provider you selected. The
          request sends the note’s title, an excerpt, and the fields to fill to that provider. Use a
          model that runs on your computer if you want the request to stay there.
        </p>
        <ol className="mt-4">
          <li>
            Open an editable note with text in it. Add a tag with fields to the note’s tags row.
            Typing the tag in the body does not add the fields.
          </li>
          <li>
            Find the tag’s group above the note body. Maya tags <strong>Jonas Weber</strong> with{' '}
            <strong>#person</strong> and leaves <strong>Role</strong> empty before her next Studio
            North call.
          </li>
          <li>
            Click the sparkles icon labeled <strong>Fill from note</strong>. If a disclosure
            appears, read it and choose <strong>Suggest values</strong> to continue or{' '}
            <strong>Not now</strong> to stop.
          </li>
        </ol>
        <FieldFillIllustration frame="fill-from-note" />
      </>
    )
  },
  {
    id: 'review-and-save',
    title: 'Review and save the values you want',
    content: (
      <>
        <ol start={4}>
          <li>
            Compare each proposal with the note. Hover over a proposed value to highlight its source
            sentence when one is available.
          </li>
          <li>
            Click the checkmark to save a value, or the cross to skip it. Choose{' '}
            <strong>Accept all</strong> to save the remaining proposals or <strong>Dismiss</strong>{' '}
            to leave them unsaved.
          </li>
          <li>
            Check the field you accepted. In Maya’s example, accepting{' '}
            <strong>Founding architect</strong> would set <strong>Role</strong>. Other fields stay
            as they were.
          </li>
        </ol>
        <FieldFillIllustration frame="review-suggestion" />
        <p>
          The illustration shows a proposal, not a saved field. To accept all proposals with the
          keyboard, press <kbd>⌘</kbd> + <kbd>Enter</kbd> on Mac or <kbd>Ctrl</kbd> +{' '}
          <kbd>Enter</kbd> on Windows and Linux.
        </p>
        <p className="mt-4">
          No sparkles icon? Check that the note is editable, the tag has an empty field, and inline
          AI is available. If the note does not contain a value, there may be no suggestion for that
          field. Accepting an unmatched suggestion for a relation field can create a new note with
          the target tag.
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
          <Link to="/features/define-fields-for-a-tag">Define fields for a tag</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/tags-with-fields#relations`}>
            Use relation fields to link notes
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

export function SuggestTagFieldValuesWithAiPage() {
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
      <PageHead page="suggestTagFieldValuesWithAi" />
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
          <h1>Suggest tag field values with AI</h1>
          <p>Propose values for empty tag fields from a note’s text, then choose what to save.</p>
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
