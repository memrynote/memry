import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/read-a-pdf-inside-a-note'

const sections = [
  {
    id: 'show-the-pdf-in-the-note',
    title: 'Show the PDF in the note',
    content: (
      <>
        <p>
          Start with an editable desktop note that contains a PDF attachment. If you haven’t added
          the file yet, <Link to="/features/attach-files-to-a-note">attach it to the note</Link> and
          choose <strong>Embedded</strong> in the picker to start with the preview.
        </p>
        <ol>
          <li>
            Find the PDF in the note. If you see a filename and a file icon instead of a page, open
            the attachment’s <strong>⋯</strong> menu next to the filename.
          </li>
          <li>
            Choose <strong>Show embedded</strong>. The first page replaces the filename in the same
            spot. You don’t have to attach the PDF again.
          </li>
        </ol>
        <a href={`${media}/show-embedded.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/show-embedded.webp`}
            width="660"
            height="580"
            alt="The Winter-proof.pdf attachment menu in Winter cover proof includes Show embedded."
          />
        </a>
      </>
    )
  },
  {
    id: 'read-the-preview',
    title: 'Read the pages inline',
    content: (
      <>
        <ol start={3}>
          <li>
            Read the page in the preview. In <strong>Winter cover proof</strong>, Maya checks the
            uncoated stock specification and the instruction not to make the plates until a dry pull
            is signed. The preview shows the printer’s instructions; the checklist above it records
            what Maya needs to do next.
          </li>
          <li>
            Close and reopen the note. Look for the proof below the checklist. It stays embedded, so
            Maya can compare the instructions with her next action without opening a separate
            reader.
          </li>
        </ol>
        <a href={`${media}/inline.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/inline.webp`}
            width="685"
            height="1154"
            alt="The reopened Winter cover proof note shows the Cover B PDF inline, with a red Hold for Approval notice telling the printer to wait for a signed dry pull."
          />
        </a>
      </>
    )
  },
  {
    id: 'switch-back-to-a-link',
    title: 'Switch back to a file link',
    content: (
      <p>
        If you want to keep the PDF without the pages taking up space, hover over the preview. Open
        its <strong>⋯</strong> menu and choose <strong>Show as link</strong>. The filename replaces
        the preview, but the attachment stays in the note. You can use{' '}
        <strong>Show embedded</strong> again whenever you need to read it inline.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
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

export function ReadPdfInsideNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="readPdfInsideNote" />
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
          <h1>Read a PDF inside a note</h1>
          <p>
            Put the pages of a PDF beside your notes in MemryNote for desktop, so you can check the
            source without opening a separate reader.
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
