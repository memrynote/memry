import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/create-a-task-inside-a-note'

const sections = [
  {
    id: 'create-the-task',
    title: 'Create a task next to your notes',
    content: (
      <>
        <p>
          Maya’s <strong>Winter issue</strong> note records the print decisions for a half-page
          layout: keep the red, use the library bench photo, and leave white around the square code.
          Lea gets the folded sheet next. Maya needs to scan the code on the paper proof, where the
          trim and the space around the code matter.
        </p>
        <ol>
          <li>
            Open an editable note in the desktop app. Start on a blank line near the decision you
            want to act on.
          </li>
          <li>
            Type <kbd>/task</kbd>. Select <strong>Task</strong>, or press <kbd>Enter</kbd> when it
            is highlighted.
          </li>
          <li>
            Type a title, such as <strong>Scan the code on the paper proof</strong>. Click outside
            the title when you’re done.
          </li>
        </ol>
        <p>
          The blank row is a draft until you give it a title. Once the task is saved, use its row to
          change the status or priority without leaving the print instructions.
        </p>
        <a href={`${mediaRoot}/task-in-note.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/task-in-note.webp`}
            width="700"
            height="600"
            alt="The Winter issue note shows Scan the code on the paper proof beneath the print instructions, with Winter Issue on the task row."
          />
        </a>
      </>
    )
  },
  {
    id: 'find-the-task-and-return',
    title: 'Find the task and return to the note',
    content: (
      <>
        <ol start={4}>
          <li>
            Hover over the new task and click the arrow labeled <strong>Open in task panel</strong>.
          </li>
          <li>
            In the task panel, click <strong>Open in Tasks</strong> to see the task in{' '}
            <strong>Tasks</strong>.
          </li>
          <li>
            In the task’s details, click <strong>Winter issue</strong> under{' '}
            <strong>Related</strong> to return to the original note.
          </li>
        </ol>
        <p>
          There is only one task. The note row and the Tasks view show the same work. MemryNote adds
          the source note under <strong>Related</strong> when you create the task, so you can get
          back to the print instructions without adding a second link.
        </p>
        <p>
          The example lands in <strong>Winter Issue</strong> because the note has that project. If
          you didn’t pick a project and the note has none, check the default under{' '}
          <strong>Settings → Tasks</strong> or look in <strong>Inbox</strong>.
        </p>
        <a href={`${mediaRoot}/task-in-tasks.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/task-in-tasks.webp`}
            width="790"
            height="132"
            alt="Tasks shows one row named Scan the code on the paper proof in the Winter Issue project."
          />
        </a>
      </>
    )
  },
  {
    id: 'choose-the-right-kind-of-item',
    title: 'Choose a task, a checkbox, or a link',
    content: (
      <ul className="space-y-2">
        <li>
          <strong>New work to track.</strong> Use <kbd>/task</kbd> to create a task. Use this for
          the paper scan so it appears in Tasks even when the note is closed.
        </li>
        <li>
          <strong>A checkmark that stays in the note.</strong> Pick <strong>Check List</strong> from
          the <kbd>/</kbd> menu. For example, tick off the trim marks you inspected. A plain
          checkbox doesn’t appear in Tasks, even after you tick it.
        </li>
        <li>
          <strong>Work that’s already in Tasks.</strong> Open the existing task and add the note
          under <strong>Related</strong>. This adds a way back to the note without creating a second
          task or inserting a task row in the note body.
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
          <a href={`${DOCS_URL}/user-guide/tasks/capturing#keeping-a-checkbox-a-checkbox`}>
            Keep a checkbox a checkbox
          </a>
        </li>
        <li>
          <Link to="/features/link-a-task-to-a-note">Link a note to an existing task</Link>
        </li>
        <li>
          <Link to="/features/insert-blocks-with-slash-commands">
            Insert blocks with slash commands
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

export function CreateATaskInsideANotePage() {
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
      <PageHead page="createATaskInsideANote" />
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
          <h1>Create a task inside a note</h1>
          <p>
            Turn a follow-up in a desktop note into a task you can track in Tasks. Open the task
            later to get back to the note where you wrote it.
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
