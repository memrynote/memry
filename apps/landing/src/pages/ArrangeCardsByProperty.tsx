import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { ArrangeCardsIllustration } from '@/v2/pages/guides/ArrangeCardsIllustration'

const sections = [
  {
    id: 'choose-a-property',
    title: 'Choose a property',
    content: (
      <>
        <p className="mb-4">
          Open an editable canvas in the desktop app and add the note cards you want to sort. The
          notes need a shared <strong>Select</strong>, <strong>Multi-select</strong>, or{' '}
          <strong>Status</strong> property with defined options. Set each note’s value before you
          run the layout.
        </p>
        <ol>
          <li>
            At the bottom of the canvas, next to <strong>Add card</strong>, click{' '}
            <strong>Lay out by property</strong>.
          </li>
          <li>
            Select a property. Maya picks <strong>Stage</strong> on her <strong>Harbor Beta</strong>{' '}
            canvas to see which notes are ready for the ferry pilot. The layout starts as soon as
            she selects it.
          </li>
        </ol>
        <ArrangeCardsIllustration frame="picker" />
      </>
    )
  },
  {
    id: 'see-the-result',
    title: 'See the result',
    content: (
      <>
        <ol start={3}>
          <li>
            Review the row of new sections to the right of the original board. Each option gets its
            own section, even if no note has that value. For example, <strong>Receipt copy</strong>{' '}
            moves into <strong>Stage: Draft</strong>, and <strong>Stage: Read</strong> is empty.
          </li>
        </ol>
        <ArrangeCardsIllustration frame="result" />
        <p className="mb-4">
          A note with multiple matching values goes to the section for the first match in the
          property’s option list. Note cards with no matching value and cards that aren’t notes stay
          where they are. The layout does not change any note’s property values.
        </p>
        <p>
          To undo the layout, press <kbd>⌘</kbd> + <kbd>Z</kbd> on macOS or <kbd>Ctrl</kbd> +{' '}
          <kbd>Z</kbd> on Windows or Linux while the canvas has focus.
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
          <Link to="/features/add-vault-items-to-a-canvas">Add vault items to a canvas</Link>
        </li>
        <li>
          <Link to="/features/add-properties-to-a-note">Add properties to a note</Link>
        </li>
        <li>
          <Link to="/features/organize-cards-into-sections">Organize cards into sections</Link>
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

export function ArrangeCardsByPropertyPage() {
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
      <PageHead page="arrangeCardsByProperty" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Arrange cards by property</h1>
          <p>
            Sort note cards into sections by their existing property values on a desktop canvas.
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
