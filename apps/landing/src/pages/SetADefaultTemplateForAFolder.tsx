import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const captures = {
  'folder-menu': {
    width: 1080,
    height: 810,
    alt: 'The Meetings folder menu shows Meeting Notes beside Set Default Template. Weekly sync with Sam is open beside it.'
  },
  'template-picker': {
    width: 592,
    height: 579,
    alt: 'Meeting Notes is selected in the folder’s template picker, above the Create Note button.'
  },
  'new-meeting-note': {
    width: 925,
    height: 814,
    alt: 'Mobile nav follow-up appears under Meetings and opens with the Meeting Notes headings Attendees, Agenda, Notes, and Action Items.'
  }
}

function GuideCapture({ name }: { name: keyof typeof captures }) {
  const src = `/guides/set-a-default-template-for-a-folder/${name}.webp`
  const { width, height, alt } = captures[name]
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width={width} height={height} alt={alt} />
    </a>
  )
}

const sections = [
  {
    id: 'set-the-default',
    title: 'Set the folder’s default',
    content: (
      <>
        <p>
          In this desktop example, Maya keeps her calls with Sam and Lea in{' '}
          <strong>Meetings</strong>. She wants the same agenda and follow-up headings each time,
          without rebuilding them or changing the notes she’s already written.
        </p>
        <ol>
          <li>
            Open your vault in the desktop app. In <strong>Collections</strong>, right-click the{' '}
            <strong>Meetings</strong> folder itself, not a note inside it. Choose{' '}
            <strong>Set Default Template</strong>.
          </li>
          <li>
            In the picker, search for <strong>Meeting Notes</strong>. Expand{' '}
            <strong>Essentials</strong> if it’s collapsed, then select the template. To use your own
            layout, select a saved template under <strong>My Templates</strong> instead.
          </li>
          <li>
            Click <strong>Create Note</strong> in the picker. Despite the label, when you open the
            picker from <strong>Set Default Template</strong>, this saves the folder setting without
            creating a note. Open the folder menu again to see <strong>Meeting Notes</strong> beside
            the command.
          </li>
        </ol>
        <GuideCapture name="template-picker" />
        <GuideCapture name="folder-menu" />
      </>
    )
  },
  {
    id: 'start-a-note-in-the-folder',
    title: 'Start a note in the folder',
    content: (
      <>
        <ol start={4}>
          <li>
            Right-click <strong>Meetings</strong> and choose <strong>New Note</strong>. Using the
            folder’s menu makes sure the note starts in <strong>Meetings</strong>.
          </li>
          <li>
            Name it <strong>Mobile nav follow-up</strong> and press <kbd>Enter</kbd>. Look for{' '}
            <strong>Attendees</strong>, <strong>Agenda</strong>, <strong>Notes</strong>, and{' '}
            <strong>Action Items</strong> in the editor before you add anything.
          </li>
        </ol>
        <GuideCapture name="new-meeting-note" />
        <p>
          Under <strong>Agenda</strong>, Maya can now put the two things she and Sam need to
          compare: the menu and the bottom bar. The headings are part of this note, so editing them
          won’t change the template.
        </p>
      </>
    )
  },
  {
    id: 'keep-existing-notes',
    title: 'Keep existing notes as they are',
    content: (
      <>
        <p>
          A folder default gives new notes a starting point. It doesn’t rewrite notes already in the
          folder. Reopen <strong>Weekly sync with Sam</strong>: its earlier decisions and links are
          still there, with no new agenda added.
        </p>
        <p>
          <strong>Apply Template</strong> is a separate action on an individual note. It replaces
          the note’s body, and MemryNote warns you before replacing text. If you want to keep the
          old discussion and add a template at the cursor, use{' '}
          <Link to="/features/use-variables-in-templates#insert-and-check">
            Insert template content
          </Link>{' '}
          instead.
        </p>
      </>
    )
  },
  {
    id: 'change-or-clear-the-default',
    title: 'Change or clear the default',
    content: (
      <p>
        Pick another template through <strong>Set Default Template</strong>, or choose{' '}
        <strong>Clear Default Template</strong> to remove this folder’s choice. Neither changes
        notes you’ve already made.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
        <li>
          <Link to="/features/organize-notes-in-nested-folders">
            Organize notes in nested folders
          </Link>
        </li>
        <li>
          <Link to="/features/create-a-note-template">Create a note template</Link>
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
    if (section.getBoundingClientRect().top > anchorOffset + 1) break
    current = id
  }
  return current
}

export function SetADefaultTemplateForAFolderPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="setADefaultTemplateForAFolder" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
              <span aria-hidden="true">/</span>
              <Link to="/features/notes">Notes</Link>
            </nav>
            <h1>Set a default template for a folder</h1>
            <p>
              In MemryNote on desktop, choose what new notes in a folder start with. Set it once,
              then open a new note to check the layout without changing the notes already there.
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
