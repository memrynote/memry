import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/review-a-project-in-the-project-hub'

const sections = [
  {
    id: 'see-whats-open',
    title: 'See what’s still open',
    content: (
      <>
        <p>
          Before June Vale’s master handoff, Maya needs to know whether the Night Bus EP mix is
          ready to send or still needs an earbuds check.
        </p>
        <ol>
          <li>
            Open a vault with an existing project in MemryNote on desktop. Under{' '}
            <strong>Projects</strong> in the sidebar, click the project name, such as{' '}
            <strong>Night Bus EP</strong>.
          </li>
          <li>
            Select <strong>All</strong> in the project hub. With <strong>Show done</strong> off,
            you’ll see open work. In the grouped view, tasks written in or linked to a project note
            sit under that note. Use the chevron next to the note to expand its tasks.
          </li>
          <li>
            Check <strong>Days left</strong> beside a task to see how soon it’s due. In Maya’s hub,{' '}
            <strong>Check on earbuds</strong> and <strong>Send 24-bit WAV</strong> are still open
            under <strong>Mix</strong>. The listening check comes before the export.
          </li>
        </ol>
        <a href={`${mediaRoot}/open-work.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/open-work.webp`}
            width="1550"
            height="614"
            alt="Night Bus EP in All, with three open tasks nested under Mix. Days left shows one day for Check on earbuds and two for Send 24-bit WAV."
          />
        </a>
      </>
    )
  },
  {
    id: 'check-whats-done',
    title: 'Check what’s already done',
    content: (
      <>
        <ol start={4}>
          <li>
            While you’re on <strong>All</strong>, open <strong>Project actions (⋯)</strong> at the
            end of the tab row and turn on <strong>Show done</strong>.
          </li>
          <li>
            Look under <strong>Mix</strong> again. <strong>Keep take 4</strong> and{' '}
            <strong>Mix vocals</strong> are there now, along with the open tasks. Maya can focus on
            checking the mix instead of revisiting the take.
          </li>
        </ol>
        <a href={`${mediaRoot}/show-done.webp`} className="block max-w-[440px] cursor-zoom-in">
          <img
            src={`${mediaRoot}/show-done.webp`}
            width="440"
            height="205"
            alt="The project’s three-dot menu in All, with Show done above Edit project and Archive project."
          />
        </a>
        <a href={`${mediaRoot}/completed-work.webp`} className="block max-w-[760px] cursor-zoom-in">
          <img
            src={`${mediaRoot}/completed-work.webp`}
            width="760"
            height="475"
            alt="After turning on Show done, three finished tasks are struck through beneath the open tasks under Mix."
          />
        </a>
        <p>
          <strong>Show done</strong> also brings past events into <strong>All</strong>. Turn it off
          again to return to the open-work view. The toggle doesn’t change any task’s status.
        </p>
      </>
    )
  },
  {
    id: 'browse-by-type',
    title: 'Browse one type of item',
    content: (
      <p>
        Select <strong>Overview</strong> for a short preview of each category. Use{' '}
        <strong>View all</strong> beside a category heading to open its full list. For example, use
        it beside <strong>Notes</strong> to find the project brief. Tabs such as{' '}
        <strong>Files</strong> and <strong>Events</strong> appear when the project has items of that
        type.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/link-a-task-to-a-note">Link a task to a note</Link>
        </li>
        <li>
          <Link to="/features/set-a-start-date-for-a-task">Set a start date for a task</Link>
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
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const anchorOffset = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart)
    const anchorLine = anchorOffset - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > anchorLine) break
    current = id
  }
  return current
}

export function ReviewAProjectInTheProjectHubPage() {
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
      <PageHead page="reviewAProjectInTheProjectHub" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/tasks">Tasks</Link>
          </nav>
          <h1>Review a project in the project hub</h1>
          <p>
            See what’s still open in a desktop project, then check what’s already done without
            leaving its hub.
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
