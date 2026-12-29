import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/break-a-task-into-subtasks'

const sections = [
  {
    id: 'add-a-subtask',
    title: 'Add a subtask',
    content: (
      <>
        <p>
          Maya needs to send the Winter Issue ad to print. Lea signs the paper proof first, so Maya
          adds the QR scan to <strong>Design the print ad</strong>, where she can check it off
          without marking the whole ad done.
        </p>
        <ol>
          <li>
            Open your vault in the desktop app. In <strong>Tasks</strong>, switch to{' '}
            <strong>List view</strong> and find the task you want to break down.
          </li>
          <li>
            Hover over the task and click <strong>Add subtask (+)</strong>. A draft row opens below
            it. Check the parent name shown in the draft.
          </li>
          <li>
            Type a title, such as <strong>Scan the QR code on the paper proof</strong>, then press{' '}
            <kbd>Enter</kbd>. MemryNote saves it and opens another draft under the same task. Add
            another step or press <kbd>Esc</kbd> to close the empty draft.
          </li>
        </ol>
        <a href={`${mediaRoot}/add-subtask.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/add-subtask.webp`}
            width="1047"
            height="293"
            alt="The QR scan is typed in an indented draft row labeled ‘in Design the print ad,’ below three existing subtasks."
          />
        </a>
      </>
    )
  },
  {
    id: 'track-progress',
    title: 'Track progress on the parent',
    content: (
      <>
        <ol start={4}>
          <li>
            Look for the new indented row. Use the chevron next to the parent task if the list is
            collapsed.
          </li>
          <li>
            Mark the subtask done. The count on the parent shows how many of its direct subtasks are
            complete.
          </li>
          <li>
            Open the parent task again. You can see the same count in <strong>Sub-issues</strong> in
            its details.
          </li>
        </ol>
        <p>
          In Maya’s project, the ad size is already confirmed. Finishing the scan brings the count
          to <strong>2/4</strong>; reviewing the proof with Lea and sending the PDF are still open.
        </p>
        <a
          href={`${mediaRoot}/reopened-parent.webp`}
          className="block max-w-[440px] cursor-zoom-in"
        >
          <img
            src={`${mediaRoot}/reopened-parent.webp`}
            width="440"
            height="605"
            alt="The reopened Design the print ad drawer says In Progress and shows 2/4 sub-issues complete, including the QR scan."
          />
        </a>
        <p>
          Give a step its own due date when it has to happen before the parent task is due. The scan
          belongs on proof day, not on the day the final PDF goes to the printer.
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
          <Link to="/features/create-a-task-inside-a-note">Create a task inside a note</Link>
        </li>
        <li>
          <Link to="/features/link-a-task-to-a-note">Link a task to a note</Link>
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

export function BreakATaskIntoSubtasksPage() {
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
      <PageHead page="breakATaskIntoSubtasks" />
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
          <h1>Break a task into subtasks</h1>
          <p>
            Add steps under a task in the desktop app and see what’s done without closing the whole
            task.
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
