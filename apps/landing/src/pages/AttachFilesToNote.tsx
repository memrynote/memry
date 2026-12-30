import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/attach-files-to-a-note'

const sections = [
  {
    id: 'open-the-attachment-picker',
    title: 'Open the attachment picker',
    content: (
      <ol>
        <li>
          Open an editable note in MemryNote on desktop. Start a new line where you want the file to
          appear.
        </li>
        <li>
          Type <kbd>/pdf</kbd> and choose <strong>PDF</strong>. The picker shows a row for adding a
          file from your computer and a list of matching files already in your vault.
        </li>
      </ol>
    )
  },
  {
    id: 'attach-a-file-from-your-computer',
    title: 'Attach a file from your computer',
    content: (
      <>
        <ol start={3}>
          <li>
            Under <strong>Show as</strong>, choose <strong>Embedded</strong> to read the PDF in the
            note. Choose <strong>Link</strong> instead if you only want a clickable filename.
          </li>
          <li>
            Select <strong>Upload a PDF…</strong> and choose your file. MemryNote copies it into the
            vault. The note doesn’t depend on the original.
          </li>
          <li>
            Close and reopen the note. The preview is still beneath your text. In{' '}
            <strong>Winter issue</strong>, Maya can read the red ink and uncoated stock
            specifications from <strong>Winter-proof.pdf</strong> beside her half-page layout
            checks. The cover proof is a reference, not the artwork she’ll send to press.
          </li>
        </ol>
        <a href={`${media}/picker.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/picker.webp`}
            width="680"
            height="340"
            alt="The PDF picker offers Upload a PDF and has Embedded selected under Show as."
          />
        </a>
        <a href={`${media}/embedded.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/embedded.webp`}
            width="690"
            height="790"
            alt="The reopened note shows the Winter Issue cover proof with red ink swatches beneath Cover reference — not for press."
          />
        </a>
      </>
    )
  },
  {
    id: 'reuse-a-file-from-your-vault',
    title: 'Reuse a file already in your vault',
    content: (
      <div className="guide-example">
        <p>
          Open the picker in another note and search by filename or the name of the note that holds
          it. Select the result under <strong>In this vault</strong>. Use <kbd>↑</kbd> and{' '}
          <kbd>↓</kbd> to move through the results, <kbd>Enter</kbd> to insert and <kbd>Esc</kbd> to
          close. Both notes point to the same stored file; there’s no second copy.
        </p>
      </div>
    )
  },
  {
    id: 'other-ways-to-attach',
    title: 'Drag a file in or choose another file type',
    content: (
      <>
        <p>
          Drag a file from your computer’s file manager into the editor. The line shows where it
          will land. This copies the file into your vault. Dragging an existing file item from
          MemryNote’s sidebar inserts a reference instead.
        </p>
        <p>
          Use <kbd>/image</kbd> for images, <kbd>/media</kbd> for media or <kbd>/file</kbd> for a
          general attachment. In the desktop editor, pick a nonempty file no larger than 100 MB.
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
          <Link to="/features/create-a-note">Create a note</Link>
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function AttachFilesToNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="attachFilesToNote" />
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
          <h1>Attach files to a note</h1>
          <p>
            Keep a source file beside the notes you’re writing. Add a PDF to a desktop note, read it
            inline, or reuse a file your vault already holds without making another copy.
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
