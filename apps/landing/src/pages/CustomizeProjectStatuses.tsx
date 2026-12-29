import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/customize-project-statuses'

const sections = [
  {
    id: 'add-a-status',
    title: 'Add a review status',
    content: (
      <>
        <p>
          In <strong>Harbor Beta</strong>, Maya needs Nina to check the two-pass ferry order before
          sign-off. <strong>Awaiting review</strong> distinguishes that handoff from a checkout test
          Maya is still running.
        </p>
        <ol>
          <li>
            Open an existing project under <strong>Projects</strong> in the desktop sidebar.
          </li>
          <li>
            Open <strong>Project actions (⋯)</strong> at the end of the project’s tabs and choose{' '}
            <strong>Edit project</strong>.
          </li>
          <li>
            Under <strong>Statuses</strong>, click <strong>Add status</strong>. Type{' '}
            <strong>Awaiting review</strong> in the new row.
          </li>
          <li>
            Click the colored dot and choose purple. Open the type menu on the same row and choose{' '}
            <strong>In Progress</strong> so tasks awaiting review still count as open.
          </li>
          <li>
            Drag the row by its handle to place it between <strong>In Progress</strong> and{' '}
            <strong>Done</strong>. Click <strong>Save</strong>.
          </li>
        </ol>
        <a href={`${mediaRoot}/status-editor.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/status-editor.webp`}
            width="512"
            height="366"
            alt="The Statuses editor shows purple Awaiting review between In Progress and Done, with In Progress selected as its type. Add status and Save are below."
          />
        </a>
      </>
    )
  },
  {
    id: 'use-the-status',
    title: 'Use the new status on a task',
    content: (
      <>
        <ol start={6}>
          <li>
            In the project’s <strong>All</strong> tab, find an open task, such as{' '}
            <strong>Check the two-pass ferry order</strong>.
          </li>
          <li>
            Click the status icon beside the task and select <strong>Awaiting review</strong>.
          </li>
          <li>
            Open the task’s status picker again. A checkmark beside <strong>Awaiting review</strong>{' '}
            confirms the selection.
          </li>
        </ol>
        <p>
          In <strong>Tasks</strong>, select <strong>Harbor Beta</strong> and switch to{' '}
          <strong>Kanban view</strong>. The ferry order appears in the{' '}
          <strong>Awaiting review</strong> column.
        </p>
        <a href={`${mediaRoot}/awaiting-review.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/awaiting-review.webp`}
            width="1150"
            height="258"
            alt="The Harbor Beta board shows Check the two-pass ferry order in Awaiting review, with two other checkout tasks still in To Do."
          />
        </a>
        <p>
          Adding a status does not move any tasks into it. The new option belongs to Harbor Beta. It
          does not change the status options for other projects or archive Harbor Beta itself.{' '}
          <strong>Archive project</strong> is a separate action in the project menu.
        </p>
      </>
    )
  },
  {
    id: 'maintain-your-statuses',
    title: 'Change or remove a status',
    content: (
      <ul className="space-y-2">
        <li>
          <strong>Change the name or color</strong> in <strong>Edit project</strong> when the stage
          still means the same thing. Change the type only if it should count differently. The{' '}
          <strong>Done</strong> type counts toward project progress regardless of the status name.
        </li>
        <li>
          <strong>Reassign tasks before removing a status.</strong> Then click the{' '}
          <strong>×</strong> on that status row and save. Tasks left on a removed status can appear
          under the project’s first status instead.
        </li>
        <li>
          <strong>Keep at least one To Do type and one Done type.</strong> Give every status a
          unique name. An unnamed row, a duplicate name, or a missing required type prevents saving.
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
          <a href={`${DOCS_URL}/user-guide/projects#project-hub`}>Use the project hub</a>
        </li>
        <li>
          <Link to="/features/switch-between-list-and-kanban-views">
            Switch between list and Kanban views
          </Link>
        </li>
        <li>
          <Link to="/features/link-a-task-to-a-note">Link a task to its source note</Link>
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

export function CustomizeProjectStatusesPage() {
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
      <PageHead page="customizeProjectStatuses" />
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
          <h1>Customize project statuses</h1>
          <p>
            Add a review stage to one desktop project so you can see which tasks are waiting for
            sign-off without counting them as done.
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
