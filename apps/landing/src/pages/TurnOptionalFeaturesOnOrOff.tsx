import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { FeatureModulesIllustration } from '@/v2/pages/guides/FeatureModulesIllustration'

const sections = [
  {
    id: 'hide-tasks',
    title: 'Hide Tasks from the rail',
    content: (
      <>
        <ol>
          <li>
            Open the vault you want to change in MemryNote on desktop. Click{' '}
            <strong>Settings</strong> at the bottom of the app rail.
          </li>
          <li>
            Select <strong>Modules</strong> in the <strong>Features</strong> group. The page heading
            is <strong>Features</strong>.
          </li>
          <li>
            Turn off the <strong>Tasks</strong> switch. The Tasks icon disappears from the app rail.
            Your tasks stay in the vault.
          </li>
        </ol>
        <FeatureModulesIllustration frame="hidden" />
      </>
    )
  },
  {
    id: 'bring-tasks-back',
    title: 'Bring Tasks back',
    content: (
      <>
        <ol>
          <li>
            In <strong>Settings → Modules</strong>, turn <strong>Tasks</strong> back on.
          </li>
          <li>
            Click <strong>Back to app</strong>, then click <strong>Tasks</strong> in the rail. Open
            your project and look for a task you had before.
          </li>
        </ol>
        <FeatureModulesIllustration frame="restored" />
        <p>
          Turning off <strong>Home</strong> is different: the Home icon stays in the rail even when
          the dashboard is off.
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
          <Link to="/features/break-a-task-into-subtasks">Break a task into subtasks</Link>
        </li>
        <li>
          <Link to="/features/review-a-project-in-the-project-hub">
            Review a project in the project hub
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

export function TurnOptionalFeaturesOnOrOffPage() {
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
      <PageHead page="turnOptionalFeaturesOnOrOff" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Turn optional features on or off</h1>
          <p>
            Hide a module in your desktop vault without deleting its data. Use the same switch to
            bring it back.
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
