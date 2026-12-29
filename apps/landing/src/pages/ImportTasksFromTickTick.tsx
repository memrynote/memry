import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

import './import-tasks-from-ticktick.css'

const sections = [
  {
    id: 'get-a-ticktick-backup',
    title: 'Get a TickTick backup',
    content: (
      <p>
        In TickTick, open <strong>Settings → Backup</strong> and download the <code>.csv</code>{' '}
        backup. Use the exported backup, not a spreadsheet you made from a list. Open the vault
        where you want the tasks in MemryNote for macOS, Windows or Linux.
      </p>
    )
  },
  {
    id: 'preview-and-import',
    title: 'Preview the CSV, then import',
    content: (
      <>
        <ol>
          <li>
            In MemryNote, open <strong>Settings → Import</strong>. Select the{' '}
            <strong>TickTick</strong> row to open <strong>Import from TickTick</strong>.
          </li>
          <li>
            Click <strong>Choose file…</strong> and select one or more CSV backups. Check the counts
            and sample task titles for each file. Expand <strong>Warnings</strong> if it appears.
          </li>
          <li>
            In the dialog, click <strong>Import</strong>. Review the counts and any skip reasons
            under <strong>Import complete</strong>, then click <strong>Done</strong>.
          </li>
        </ol>
        <div className="ticktick-illustrations">
          <figure className="ticktick-source">
            <div className="ticktick-window" data-ui>
              <div className="ticktick-bar">Settings › Import</div>
              <div className="ticktick-pane">
                <div className="ticktick-source-row">
                  <div>
                    <strong>TickTick</strong>
                    <p>Import a TickTick backup (.csv) as projects, tasks and reminders</p>
                  </div>
                  <span>.csv</span>
                  <span aria-hidden="true">›</span>
                </div>
              </div>
            </div>
            <figcaption>
              <strong>Illustration · synthetic data</strong>
              <span>Select the TickTick row itself to open the import dialog.</span>
            </figcaption>
          </figure>
          <figure>
            <div className="ticktick-window" data-ui>
              <div className="ticktick-bar">Settings › Import</div>
              <div className="ticktick-pane">
                <strong className="ticktick-title">Import from TickTick</strong>
                <div className="ticktick-controls">
                  <span className="ticktick-control">Choose file…</span>
                  <span>1 file selected</span>
                </div>
                <div className="ticktick-readout">
                  <strong>TickTick-Harbor-backup.csv</strong>
                  <p>2 projects · 4 tasks · 1 sub-task · 2 reminders</p>
                  <p>Confirm ferry fare with Nina · Check return crossings</p>
                  <div className="ticktick-warning">
                    <strong>Warnings (1)</strong>
                    <p>TickTick folders have no Memry equivalent and were dropped</p>
                  </div>
                </div>
                <span className="ticktick-control ticktick-primary">Import</span>
              </div>
            </div>
            <figcaption>
              <strong>Illustration · synthetic data</strong>
              <span>The preview counts both Harbor Beta and the existing Inbox mapping.</span>
            </figcaption>
          </figure>
          <figure>
            <div className="ticktick-window" data-ui>
              <div className="ticktick-bar">Settings › Import</div>
              <div className="ticktick-pane">
                <strong className="ticktick-title">Import from TickTick</strong>
                <div className="ticktick-readout">
                  <strong>Import complete</strong>
                  <p>4 items imported</p>
                  <p>1 skipped</p>
                  <p className="ps-3">1 item: reminder in the past</p>
                </div>
                <span className="ticktick-control ticktick-primary">Done</span>
              </div>
            </div>
            <figcaption>
              <strong>Illustration · synthetic data</strong>
              <span>The past reminder is skipped; its task still imports.</span>
            </figcaption>
          </figure>
        </div>
      </>
    )
  },
  {
    id: 'find-your-imported-tasks',
    title: 'Find your imported tasks',
    content: (
      <div className="space-y-3">
        <p>
          Named lists become projects. <strong>Inbox</strong> (or a blank list name) goes into the
          existing Inbox. Under <strong>Projects</strong>, open the imported project and look for
          the parent task. A subtask whose parent is missing from the same CSV imports as a
          top-level task; the preview flags it.
        </p>
        <p>
          In the example, <strong>Harbor Beta</strong> contains{' '}
          <strong>Confirm ferry fare with Nina</strong> and its subtask{' '}
          <strong>Check return crossings</strong>. Look in <strong>Inbox</strong> for{' '}
          <strong>Send Nina the ferry test window</strong>.
        </p>
        <p>
          Two or more named kanban columns in a project list become statuses. TickTick folders don’t
          carry over. Check the dates and reminders on tasks you rely on: a timed due date can keep
          its time, but a start date is imported without one.
        </p>
        <p>Import each backup once. Repeating the import creates new tasks, including in Inbox.</p>
      </div>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/customize-project-statuses">Customize project statuses</Link>
        </li>
        <li>
          <Link to="/features/group-and-sort-tasks">Group and sort tasks</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/import-ticktick#what-gets-imported`}>
            TickTick import field mappings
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

export function ImportTasksFromTickTickPage() {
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
      <PageHead page="importTasksFromTickTick" />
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
          <h1>Import tasks from TickTick</h1>
          <p>
            Move tasks from a TickTick CSV backup into MemryNote on desktop, without connecting your
            TickTick account. Check where the lists and subtasks land.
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
