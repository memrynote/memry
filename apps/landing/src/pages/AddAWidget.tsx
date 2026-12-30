import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { TasksWidgetIllustration } from '@/v2/pages/guides/TasksWidgetIllustration'

const sections = [
  {
    id: 'before-you-start',
    title: 'Before you start',
    content: (
      <p>
        Use iOS or iPadOS 26 or later. Open MemryNote at least once after installing it so it can
        appear in the widget gallery. Open the vault you want to see and make sure Tasks is on. To
        see task titles on the widget, leave <strong>Show Content in Widgets</strong> on in{' '}
        <strong>Settings → General</strong> inside MemryNote. When it’s off, Tasks shows counts
        instead of task rows.
      </p>
    )
  },
  {
    id: 'add-the-tasks-widget',
    title: 'Add the Tasks widget',
    content: (
      <>
        <ol>
          <li>Touch and hold an empty area of the Home Screen until the icons jiggle.</li>
          <li>
            Tap <strong>Edit</strong>, then <strong>Add Widget</strong>.
          </li>
          <li>
            In <strong>Search Widgets</strong>, enter <strong>MemryNote</strong> and tap it in the
            results.
          </li>
          <li>
            Swipe to the medium <strong>Tasks</strong> preview. Tap <strong>Add Widget</strong>{' '}
            below it.
          </li>
        </ol>
        <TasksWidgetIllustration scene="gallery" />
        <ol start={5}>
          <li>
            Tap <strong>Done</strong> to exit Home Screen editing. Look for the tile labeled{' '}
            <strong>MemryNote</strong> with <strong>Today</strong> at the top.
          </li>
        </ol>
        <p>
          The gallery uses sample tasks. Once placed, the widget shows the last summary MemryNote
          wrote for the open vault. Maya uses <strong>Today</strong> to see that{' '}
          <strong>Review proof with Lea</strong> is still open before the Studio North print run.
        </p>
        <TasksWidgetIllustration scene="home" />
      </>
    )
  },
  {
    id: 'if-the-widget-does-not-appear-or-update',
    title: 'If the widget doesn’t appear or update',
    content: (
      <ul>
        <li>
          If <strong>MemryNote</strong> isn’t in the gallery, open the app and look again. If you
          locked the app through the system’s <strong>Require Face ID</strong> option, the system
          doesn’t offer its widgets.
        </li>
        <li>
          If the tile says <strong>Open Memry</strong> or <strong>Open Memry to update</strong>,
          open MemryNote with the intended vault and return to the Home Screen. The widget shows the
          last summary, not a live view of the vault.
        </li>
        <li>
          Medium <strong>Tasks</strong> is available on iPhone and iPad. Extra large is iPad only,
          and only for widgets that offer it. Lock Screen widgets use a separate setup flow.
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
          <a href={`${DOCS_URL}/user-guide/iphone-widgets`}>
            iPhone and iPad widgets: sizes, options, and Lock Screen setup
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/on-iphone`}>Tasks on iPhone</a>
        </li>
        <li>
          <Link to="/features/tasks">Explore Tasks in MemryNote</Link>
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

export function AddAWidgetPage() {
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
      <PageHead page="addAWidgetOnIphoneOrIpad" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Add a widget on iPhone or iPad</h1>
          <p>
            Put the medium <strong>Tasks</strong> widget on your Home Screen to see what’s due today
            without opening MemryNote.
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
