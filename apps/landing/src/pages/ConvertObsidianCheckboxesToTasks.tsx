import '@/v2/v2.css'
import { useLayoutEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const exampleTask = 'Confirm East Quay photo credit'

function CopyConversionIllustration() {
  return (
    <div className="my-6 grid gap-4 min-[720px]:grid-cols-2">
      {(['before', 'after'] as const).map((stage) => (
        <figure
          key={stage}
          id={stage}
          className="min-w-0 scroll-mt-24 overflow-hidden rounded-xl border border-[var(--v2-rule)] bg-[var(--v2-paper-sunk)]"
        >
          <div className="border-b border-[var(--v2-rule)] px-4 py-3 text-sm">
            <strong>Studio North-memrynote</strong> / {stage === 'before' ? 'Notes' : 'Tasks'}
          </div>
          <div className="grid gap-2 bg-[var(--v2-tile)] p-4 text-sm">
            <strong>{stage === 'before' ? 'Website Redesign Brief' : 'Tasks'}</strong>
            <span>
              {stage === 'before' ? 'Use the courtyard photo in the proof.' : 'Export the proof'}
            </span>
            <span className="flex items-start gap-2 rounded bg-[var(--v2-paper-sunk)] px-2 py-1 font-semibold">
              <span
                aria-hidden="true"
                className={`mt-1.5 size-3 shrink-0 border border-current ${stage === 'before' ? 'rounded-xs' : 'rounded-full'}`}
              />
              {exampleTask}
            </span>
            <span>
              {stage === 'before'
                ? 'Send the proof after confirming the credit.'
                : 'Send the proof'}
            </span>
          </div>
          <figcaption className="grid gap-1 px-4 py-3 text-sm">
            <strong>Copied Markdown · {stage}</strong>
            <code className="min-w-0 wrap-anywhere">
              - [ ] {exampleTask}
              {stage === 'after' ? ' {task:<id>}' : ''}
            </code>
            <span>Illustration · synthetic data</span>
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

const sections = [
  {
    id: 'open-a-copy-first',
    title: 'Open a copy first',
    content: (
      <div className="space-y-4">
        <p>
          Use MemryNote for Mac, Windows or Linux and an Obsidian vault folder you can read and
          copy. You don’t need an export.
        </p>
        <p>
          <strong>Don’t choose Open original if you need to preserve the original.</strong> In a
          vault opened in place, simply opening a note can rewrite eligible Obsidian Tasks plugin
          lines, even if you don’t edit it. MemryNote keeps a supported due date on the task, but
          Obsidian no longer finds that date on the rewritten line.
        </p>
        <p>
          <strong>Check the original folder before selecting it.</strong> MemryNote offers the copy
          prompt only if the folder contains a <code>.obsidian</code> folder and no{' '}
          <code>.memry</code> folder. Otherwise, copy only the Markdown notes and their attachments
          into a new, disposable folder, keeping their relative paths.{' '}
          <strong>
            Do not copy <code>.memry</code>.
          </strong>{' '}
          It can carry the original vault’s identity into the duplicate. Choose{' '}
          <strong>Open folder as vault</strong> and select only the new folder.
        </p>
        <ol>
          <li>
            If the original meets both conditions for the copy prompt, choose{' '}
            <strong>Open folder as vault</strong> from the vault picker or the current vault’s
            sidebar menu and select the Obsidian vault folder.
          </li>
          <li>
            At <strong>Open a copy of this Obsidian vault?</strong>, choose{' '}
            <strong>Create copy</strong>, or <strong>Open copy</strong> if one already exists.
            MemryNote opens a separate vault, typically named <code>&lt;vault&gt;-memrynote</code>{' '}
            beside the original. If you’re unsure at the prompt, choose <strong>Cancel</strong>.
          </li>
        </ol>
        <p>Confirm you’re in the copy before opening any notes.</p>
      </div>
    )
  },
  {
    id: 'convert-one-checkbox',
    title: 'Convert one checkbox',
    content: (
      <div className="space-y-4">
        <p>
          Maya wants <strong>{exampleTask}</strong> in Tasks before she sends the website proof.
          It’s a plain checkbox in the copied <strong>Website Redesign Brief</strong>, not a line
          with Obsidian Tasks fields.
        </p>
        <ol>
          <li>
            Before opening the copied note, go to <strong>Settings → Editor → Checklists</strong>{' '}
            and turn off <strong>Turn checklist items into tasks</strong>. Use a top-level checkbox
            outside any existing task so it stays plain until you convert it.
          </li>
          <li>
            Open the copied note and right-click the checkbox row. The right-click itself converts
            the checkbox into a linked task block.
          </li>
          <li>
            Open <strong>Tasks</strong> and find <strong>{exampleTask}</strong>. Once the note
            saves, the copied Markdown line ends in <code>{'{task:<id>}'}</code>. The original
            Markdown file hasn’t changed.
          </li>
        </ol>
        <CopyConversionIllustration />
      </div>
    )
  },
  {
    id: 'what-happens-to-obsidian-tasks-fields',
    title: 'What happens to Obsidian Tasks fields?',
    content: (
      <div className="space-y-4">
        <p>
          This is separate from the right-click action. With{' '}
          <strong>Turn checklist items into tasks</strong> enabled, opening a copied note can
          convert eligible top-level lines on first open. MemryNote reads both the plugin’s emoji
          and inline-field formats. For example, the copied Markdown changes like this:
        </p>
        <div className="grid gap-2 rounded-lg bg-[var(--v2-paper-sunk)] p-4 text-sm">
          <code className="wrap-anywhere">- [ ] Email the East Quay proof 📅 2027-02-12 ⏫</code>
          <code className="wrap-anywhere">- [ ] Email the East Quay proof {'{task:<id>}'}</code>
        </div>
        <p>
          The new task has a due date of February 12, 2027 and <strong>High</strong> priority. Its
          description retains the original checkbox text, including the date and priority symbols,
          without the Markdown checkbox prefix. Reopening the note doesn’t duplicate a task whose
          line already has a MemryNote task ID.
        </p>
        <p>
          Lines with a Tasks plugin ID, a dependency or an Obsidian block link are left alone, even
          if you try to convert them manually. Custom checkbox states such as <code>- [/]</code> are
          also left unchanged.
        </p>
      </div>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/open-an-existing-folder-as-a-vault">
            Open an existing folder as a vault
          </Link>
        </li>
        <li>
          <Link to="/features/link-a-task-to-a-note">Link a task to a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/tasks/import-obsidian#what-maps-where`}>
            Obsidian Tasks field mappings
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function ConvertObsidianCheckboxesToTasksPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  useLayoutEffect(() => {
    // The lazy guide can reveal after the router's initial hash scroll.
    const target = document.getElementById(window.location.hash.slice(1))
    if (target?.closest('#guide')) scrollToLandingTarget(target, { immediate: true })
  }, [])

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="convertObsidianCheckboxesToTasks" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
            </nav>
            <h1>Convert Obsidian checkboxes to tasks</h1>
            <p>
              Turn a checkbox into a MemryNote task. Work in a copy so Obsidian can still read the
              original Markdown as written.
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
    </>
  )
}
