import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/choose-a-default-project'

const sections = [
  { id: 'set-the-default', title: 'Set the default in Settings' },
  { id: 'check-the-destination', title: 'Check where a new task goes' },
  { id: 'change-or-clear-the-default', title: 'Change or clear the default' },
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function ChooseADefaultProjectPage() {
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
      <PageHead page="chooseADefaultProject" />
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
          <h1>Choose a default project</h1>
          <p>
            Give new tasks a home when you don’t choose a project. Start with an existing project in
            MemryNote on desktop.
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
          <section id="set-the-default">
            <h2>Set the default in Settings</h2>
            <p>
              Maya owes June a full mix and a clean instrumental. While she finishes the exports,
              she wants to capture mix checks in <strong>Night Bus EP</strong> without picking the
              project every time.
            </p>
            <ol>
              <li>
                Open <strong>Settings</strong>, select <strong>Modules</strong>, and click the gear
                next to <strong>Tasks</strong>.
              </li>
              <li>
                Open <strong>Default Project</strong> and choose <strong>Night Bus EP</strong>. The
                selected name appears in the field immediately.
              </li>
            </ol>
            <a href={`${media}/choose-project.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/choose-project.webp`}
                width="725"
                height="335"
                alt="In Tasks settings, the Default Project menu offers No default (use Personal), Inbox, and Night Bus EP."
              />
            </a>
          </section>
          <section id="check-the-destination">
            <h2>Check where a new task goes</h2>
            <ol start={3}>
              <li>
                Open <strong>Tasks</strong>. If the toolbar is scoped to a single project, open the
                project picker and select <strong>All projects</strong> so you can compare where
                tasks land.
              </li>
              <li>
                In <strong>Add a task…</strong>, type <strong>Check the instrumental tail</strong>{' '}
                and press <kbd>Enter</kbd>. The saved row shows <strong>Night Bus EP</strong>.
              </li>
              <li>
                For a task that doesn’t belong to the EP, type{' '}
                <strong>Return the spare studio key +Inbox</strong> and submit it. That row shows{' '}
                <strong>Inbox</strong>; the default is still <strong>Night Bus EP</strong>.
              </li>
            </ol>
            <a href={`${media}/project-results.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/project-results.webp`}
                width="1242"
                height="222"
                alt="In All projects, Check the instrumental tail is filed under Night Bus EP, while Return the spare studio key is filed under Inbox."
              />
            </a>
            <p>
              If you add a task inside a project or filter Tasks to one project, that project takes
              precedence. In the <strong>Add Task</strong> form, change the prefilled{' '}
              <strong>Project</strong> field to file just that task elsewhere.
            </p>
          </section>
          <section id="change-or-clear-the-default">
            <h2>Change or clear the default</h2>
            <p>
              In the Tasks project picker, hover over a project and click the house icon. Clicking
              the project name filters the current tab instead. The filled house marks the default;
              setting it here leaves the current view in place. A Tasks tab with no project choice
              of its own uses the default.
            </p>
            <a href={`${media}/project-picker.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/project-picker.webp`}
                width="352"
                height="221"
                alt="All projects is checked as the current Tasks view, while a filled house marks Night Bus EP as the default."
              />
            </a>
            <p>
              You can also turn on <strong>Default project</strong> in <strong>Edit project</strong>
              . The switch applies immediately. To clear the default, click the filled house again
              or pick <strong>No default (use Personal)</strong> in Settings. Quick adds without a
              selected project then land in the built-in <strong>Inbox</strong> project. Changing
              the default doesn’t move any existing tasks.
            </p>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <a href={`${DOCS_URL}/user-guide/projects#creating-a-project`}>Create a project</a>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/tasks/capturing`}>Capture tasks</a>
              </li>
              <li>
                <Link to="/features/group-and-sort-tasks">Group and sort tasks</Link>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
