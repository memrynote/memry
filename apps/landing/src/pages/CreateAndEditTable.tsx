import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

function GuideShot({
  file,
  width,
  height,
  alt
}: {
  file: string
  width: number
  height: number
  alt: string
}) {
  const src = `/guides/create-and-edit-a-table/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in" style={{ maxInlineSize: width }}>
      <img src={src} width={width} height={height} alt={alt} loading="lazy" />
    </a>
  )
}

const sections = [
  {
    id: 'insert-a-table',
    title: 'Insert a table',
    content: (
      <>
        <p>
          Open an editable note in the desktop app. In this example, Maya puts the proof checks
          under the pencil marks in her <strong>Winter issue</strong> note, so Lea can compare them
          with the folded sheet without losing the instructions they came from.
        </p>
        <ol>
          <li>
            Start a new line in the note body and type <kbd>/table</kbd>. Choose{' '}
            <strong>Table</strong> to open the size picker. The note stays unchanged until you
            choose a size.
          </li>
          <li>
            Point to the square for <strong>3 rows × 2 columns</strong> and click it. You can also
            use the arrow keys to change the size and press <kbd>Enter</kbd> to insert it, or{' '}
            <kbd>Esc</kbd> to close the picker without inserting a table.
          </li>
        </ol>
        <GuideShot
          file="size-picker"
          width={664}
          height={467}
          alt="The size picker beneath the Winter issue proof notes, with three rows and two columns selected."
        />
        <p>The first row is the header, so three rows give you a header and two rows for checks.</p>
      </>
    )
  },
  {
    id: 'fill-the-cells',
    title: 'Fill the cells',
    content: (
      <>
        <ol start={3}>
          <li>
            Click the first cell and type <strong>Check</strong>. Click the cell beside it and type{' '}
            <strong>Specification</strong>. Use the header to name what goes in each column.
          </li>
          <li>
            In the next two rows, enter <strong>Trim</strong> with <strong>180 × 118 mm</strong> and{' '}
            <strong>Bleed</strong> with <strong>3 mm on every side</strong>. Keep each specification
            beside the check it belongs to.
          </li>
        </ol>
        <GuideShot
          file="before"
          width={665}
          height={389}
          alt="A two-column proof table with Check and Specification as headers and filled rows for Trim and Bleed."
        />
      </>
    )
  },
  {
    id: 'add-a-row',
    title: 'Add a row',
    content: (
      <>
        <ol start={5}>
          <li>
            Point inside the <strong>Bleed</strong> cell. Click the dotted handle on the right edge
            of that cell to open its border menu.
          </li>
          <li>
            Choose <strong>Add row below</strong>. In the new row, enter <strong>QR code</strong>{' '}
            and <strong>Keep white space around the code</strong>.
          </li>
        </ol>
        <GuideShot
          file="add-row"
          width={338}
          height={400}
          alt="The Bleed cell’s border menu shows Add row below, which inserts a blank row after Bleed."
        />
      </>
    )
  },
  {
    id: 'add-a-column',
    title: 'Add a column',
    content: (
      <>
        <ol start={7}>
          <li>
            Point inside the <strong>Specification</strong> header cell and open the dotted handle
            on its right edge. Choose <strong>Add column right</strong>.
          </li>
          <li>
            Name the new header <strong>On paper</strong>. On the <strong>QR code</strong> row,
            enter <strong>Scan the folded proof</strong>.
          </li>
        </ol>
        <GuideShot
          file="add-column"
          width={524}
          height={332}
          alt="The Specification cell’s border menu shows Add column right, with Trim, Bleed, and QR code visible in the table."
        />
        <p>
          Reopen the note to see the three checks under the same header. The QR code row now says
          both what to leave in the artwork and what to test: scan the printed proof, not the
          screen. Leave cells blank if there is no separate paper check to record.
        </p>
        <GuideShot
          file="after"
          width={665}
          height={389}
          alt="The reopened Winter issue note shows Trim, Bleed, and QR code, with Scan the folded proof in the On paper column."
        />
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

export function CreateAndEditTablePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="createAndEditTable" />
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
          <h1>Create and edit a table</h1>
          <p>
            Put related checks in a table inside a MemryNote note. Start with column headings, then
            add rows for more checks and columns for details you did not need at first.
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
