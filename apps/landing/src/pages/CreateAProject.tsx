import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-project-creation',
    title: 'Start in the Projects sidebar',
    content: (
      <>
        <p>
          Maya’s <strong>Night Bus brief</strong> calls for two files for June Vale: the full mix
          and a clean instrumental at 48 kHz. The <strong>Night Bus EP</strong> project holds the
          mix work. Maya makes a separate <strong>Night Bus Masters</strong> project to track what
          still needs checking before delivery.
        </p>
        <ol>
          <li>Open the vault where you want to keep the project in the desktop app.</li>
          <li>
            Point to the <strong>Projects</strong> heading in the sidebar and click{' '}
            <strong>+</strong> (<strong>New project</strong>). The <strong>Create project</strong>{' '}
            dialog opens.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'set-up-the-project',
    title: 'Name the project and choose its statuses',
    content: (
      <>
        <ol start={3}>
          <li>
            In <strong>Project name</strong>, type <strong>Night Bus Masters</strong>. Use the icon
            button and <strong>Color</strong> to distinguish it from the EP project in the sidebar.
            Under <strong>Description (optional)</strong>, you can record the delivery scope: “Full
            mix and clean instrumental for June, both at 48 kHz.”
          </li>
          <li>
            Under <strong>Statuses</strong>, keep <strong>To Do</strong>,{' '}
            <strong>In Progress</strong>, and <strong>Done</strong>, or rename a stage to match how
            you work. Maya renames <strong>In Progress</strong> to <strong>Checking masters</strong>{' '}
            and leaves its type unchanged. An export stays open while she listens for mix problems.
            It counts as finished when she moves it to <strong>Done</strong>.
          </li>
          <li>
            Click <strong>Create</strong>. The dialog closes and <strong>Night Bus Masters</strong>{' '}
            appears under <strong>Projects</strong>.
          </li>
        </ol>
        <a href="/guides/create-a-project/create-dialog.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-project/create-dialog.webp"
            width="536"
            height="808"
            alt="Create project dialog for Night Bus Masters, with Teal selected and Checking masters set to the In Progress type."
          />
        </a>
      </>
    )
  },
  {
    id: 'open-the-new-project',
    title: 'Open the project and add the first task',
    content: (
      <>
        <ol start={6}>
          <li>
            Click <strong>Night Bus Masters</strong> in the sidebar to open its project hub.
          </li>
          <li>
            In the <strong>Add to Night Bus Masters</strong> field, type{' '}
            <strong>Export the clean instrumental</strong> and press <kbd>Enter</kbd>. The task
            appears in <strong>All</strong> for the new project.
          </li>
        </ol>
        <a href="/guides/create-a-project/project-hub.webp" className="block cursor-zoom-in">
          <img
            src="/guides/create-a-project/project-hub.webp"
            width="840"
            height="284"
            alt="Night Bus Masters is open in the project hub. All shows Export the clean instrumental, and Night Bus EP remains a separate sidebar project."
          />
        </a>
        <p>
          Creating a project does not move existing work. Maya can track the instrumental export
          here while her mix tasks stay in <strong>Night Bus EP</strong>.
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
          <a href={`${DOCS_URL}/user-guide/projects#editing-statuses`}>Edit project statuses</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/projects#linking-notes-events-and-files`}>
            Link notes, events, and files to a project
          </a>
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

export function CreateAProjectPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="createAProject" />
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
          <h1>Create a project</h1>
          <p>
            Create a project in MemryNote on desktop, set its task statuses, and add your first task
            in the new project hub.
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
