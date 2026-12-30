import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Check, Download } from 'lucide-react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const draft = 'Meet under the clock at Rossio before the Sintra train.'

function ActionButtonIllustration({ frame }: { frame: 'control' | 'composer' }) {
  const isControl = frame === 'control'

  return (
    <figure className="action-button-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{isControl ? 'Quick Capture selected under Controls.' : 'Draft ready to save.'}</span>
        <span className="sr-only">
          {isControl
            ? 'Action Button settings schematic, with the MemryNote control assigned.'
            : `Unsaved draft: ${draft} Inbox is selected and the Save checkmark is visible.`}
        </span>
      </figcaption>
      {isControl ? (
        <div className="action-button-plate" aria-hidden="true">
          <div className="action-button-bar">Action Button</div>
          <div className="action-button-panel">
            <div className="action-button-mode">Controls</div>
            <div className="action-button-choice">
              <Download aria-hidden="true" size={18} />
              <strong>Quick Capture</strong>
              <Check aria-hidden="true" size={18} />
            </div>
          </div>
        </div>
      ) : (
        <div className="action-button-plate" aria-hidden="true">
          <div className="action-button-panel">
            <div className="action-button-grip" />
            <div className="action-button-draft">{draft}</div>
            <div className="action-button-toolbar">
              <strong>Inbox</strong>
              <span>Task</span>
              <span>Note</span>
              <span>Journal</span>
              <span className="action-button-save">
                <Check aria-hidden="true" size={18} />
              </span>
            </div>
          </div>
        </div>
      )}
    </figure>
  )
}

const sections = [
  {
    id: 'before-you-start',
    title: 'Before you start',
    content: (
      <p>
        Use an iPhone with a physical Action button and MemryNote installed. Open your vault in
        MemryNote first. To save this example to <strong>Inbox</strong>, make sure the Inbox module
        is on. These steps don’t apply to iPad or to iPhones with a Ring/Silent switch instead of an
        Action button.
      </p>
    )
  },
  {
    id: 'assign-quick-capture',
    title: 'Assign Quick Capture',
    content: (
      <>
        <ol>
          <li>
            Open the iPhone <strong>Settings</strong> app and tap <strong>Action Button</strong>.
          </li>
          <li>
            Swipe to <strong>Controls</strong>. Open the control picker and choose MemryNote’s{' '}
            <strong>Quick Capture</strong>.
          </li>
          <li>
            Press and hold the Action button to open the Quick Capture composer. If prompted, unlock
            your vault first.
          </li>
        </ol>
        <ActionButtonIllustration frame="control" />
        <p>
          Choose <strong>Controls</strong>, not <strong>Shortcut</strong>. The Quick Capture app
          shortcut in Apple’s Shortcuts app is a separate way to open the composer.
        </p>
      </>
    )
  },
  {
    id: 'save-to-inbox',
    title: 'Save a capture to Inbox',
    content: (
      <>
        <ol>
          <li>Type what you want to remember. Maya writes: “{draft}”</li>
          <li>
            Select <strong>Inbox</strong> if it isn’t selected, then tap the checkmark, labeled{' '}
            <strong>Save</strong> for VoiceOver.
          </li>
          <li>
            Look for <strong>Added to Inbox</strong>. Tap <strong>View</strong> on that message to
            open the saved capture.
          </li>
        </ol>
        <ActionButtonIllustration frame="composer" />
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/iphone-widgets#controls-and-the-action-button`}>
            Controls and the Action button
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/inbox/on-iphone`}>Inbox on iPhone</a>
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

export function SetUpAnIphoneActionButtonShortcutPage() {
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
      <PageHead page="setUpAnIphoneActionButtonShortcut" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Set up an iPhone Action button shortcut</h1>
          <p>
            Open MemryNote’s Quick Capture composer with the Action button and save an idea to
            Inbox.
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
