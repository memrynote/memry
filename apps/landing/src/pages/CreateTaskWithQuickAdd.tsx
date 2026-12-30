import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const illustrations = {
  'quick-add-entry': {
    title: 'Task shorthand in the Quick Add field',
    height: 598,
    compactHeight: 666,
    alt: 'Tasks is on All with All projects selected. The Quick Add field contains Scan the QR code on paper, followed by @tomorrow, !high, and #print.'
  },
  'quick-add-saved': {
    title: 'Saved Quick Add task in Tomorrow',
    height: 640,
    compactHeight: 612,
    alt: 'In Tasks, Tomorrow is selected and the Add a task field is empty. The saved task reads Scan the QR code on paper, with High priority and the print tag.'
  }
}

function QuickAddIllustration({ frame }: { frame: keyof typeof illustrations }) {
  const { title, height, compactHeight, alt } = illustrations[frame]
  const base = `/guides/create-a-task-with-quick-add/${frame}`
  return (
    <figure aria-label={title} className="my-6">
      <a href={`${base}.webp`} className="block cursor-zoom-in">
        <picture className="block">
          <source
            media="(max-width: 679px)"
            srcSet={`${base}-compact.webp`}
            width="712"
            height={compactHeight}
          />
          <img src={`${base}.webp`} width="1328" height={height} alt={alt} className="!my-0" />
        </picture>
      </a>
      <figcaption className="mt-2 text-sm">Illustration · synthetic data</figcaption>
    </figure>
  )
}

const sections = [
  {
    id: 'enter-the-task',
    title: 'Enter the task and its properties',
    content: (
      <>
        <p>Open your vault in MemryNote on desktop with the Tasks module turned on.</p>
        <ol className="mt-4">
          <li>
            Open <strong>Tasks</strong>. Select <strong>All</strong> and{' '}
            <strong>All projects</strong>.
          </li>
          <li>
            Click <strong>Add a task…</strong> at the top. Its accessible name is{' '}
            <strong>Quick add task</strong>.
          </li>
          <li>
            Type the task title, then add the shorthand on the same line:
            <code className="mt-2 block">Scan the QR code on paper @tomorrow !high #print</code>
          </li>
        </ol>
        <p className="mt-4">
          Maya needs to test the QR code on a paper proof before Lea reviews the Winter issue
          layout. Here, <code>@tomorrow</code> sets the due date, <code>!high</code> sets{' '}
          <strong>High</strong> priority, and <code>#print</code> adds the <code>print</code> tag.
        </p>
        <QuickAddIllustration frame="quick-add-entry" />
      </>
    )
  },
  {
    id: 'save-and-find-the-task',
    title: 'Save and find the task',
    content: (
      <>
        <ol start={4}>
          <li>
            Press <kbd>Enter</kbd> in the field. The field clears and the task is saved as{' '}
            <strong>Scan the QR code on paper</strong>, without the shorthand in its title.
          </li>
          <li>
            Select <strong>Tomorrow</strong> to find the task on its due date. Leave{' '}
            <strong>All projects</strong> selected if you’re not sure which project contains it.
          </li>
        </ol>
        <QuickAddIllustration frame="quick-add-saved" />
        <p>If the task isn’t visible, check whether a task filter is still on.</p>
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/set-task-dates-with-natural-language">
            Set task dates with natural language
          </Link>
        </li>
        <li>
          <Link to="/features/build-and-save-a-task-filter">Build and save a task filter</Link>
        </li>
      </ul>
    )
  }
]

function subscribeToViewport(update: () => void) {
  window.addEventListener('scroll', update, { passive: true })
  window.addEventListener('resize', update, { passive: true })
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

export function CreateTaskWithQuickAddPage() {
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
      <PageHead page="createATaskWithQuickAdd" />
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
          <h1>Create a task with Quick Add</h1>
          <p>Use one line in desktop Tasks to set a title, due date, priority, and tag.</p>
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
