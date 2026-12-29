import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/use-a-custom-icon'

const sections = [
  {
    id: 'open-the-icon-picker',
    title: 'Open the icon picker',
    content: (
      <>
        <p>
          Lea picked the red half-page proof for Studio North’s winter issue. Maya gives the{' '}
          <strong>Winter issue</strong> note a red proof mark so she can spot it beside the studio’s
          web drafts without opening each note.
        </p>
        <ol>
          <li>Open your vault and the note you want to mark in the desktop app.</li>
          <li>
            Click the icon next to the note’s title, then choose <strong>Custom</strong>. If the
            note has no icon yet, open its folder as a tab, right-click the note there and choose{' '}
            <strong>Set Icon</strong>.
          </li>
        </ol>
        <p>
          To mark a folder instead, click its icon in the sidebar and open the same{' '}
          <strong>Custom</strong> tab.
        </p>
      </>
    )
  },
  {
    id: 'add-and-apply-the-image',
    title: 'Add and apply your image',
    content: (
      <>
        <ol start={3}>
          <li>
            Click <strong>Drop an image or click to upload</strong> to open your computer’s file
            picker. Choose your image. Maya uses <strong>Red proof.svg</strong>.
          </li>
          <li>
            In <strong>Custom</strong>, select the new <strong>Red proof</strong> row. Uploading
            adds the file to the library; picking the row gives the note its icon. If{' '}
            <strong>Background color</strong> opens, choose <strong>Done</strong> to keep the
            current background.
          </li>
        </ol>
        <a href={`${media}/picker.webp`} className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet={`${media}/picker-mobile.webp`}
              width="385"
              height="365"
            />
            <img
              src={`${media}/picker.webp`}
              width="750"
              height="624"
              alt="The Winter issue note’s Custom tab shows the upload button and the Red proof icon ready to select."
            />
          </picture>
        </a>
        <p>
          Use a PNG, JPG, GIF, WebP or SVG up to 2 MB. A clear shape works better than small text:
          MemryNote shrinks raster images to at most 128 pixels on the longest edge and uses only
          the first frame of a GIF.
        </p>
        <p>
          You can also drop a file onto the panel or paste a direct image URL into{' '}
          <strong>Or paste an image link</strong> and press <kbd>Enter</kbd>. The desktop app
          downloads a copy into your vault; it does not fetch the image again each time you see the
          icon. Use a local file if you’re offline.
        </p>
      </>
    )
  },
  {
    id: 'find-and-reuse-the-icon',
    title: 'Find and reuse the icon',
    content: (
      <>
        <p>
          Switch to another note, then reopen <strong>Winter issue</strong> from{' '}
          <strong>Studio North</strong> in Collections. The red proof mark appears next to the title
          and beside the same note in the sidebar. The title and text stay the same.
        </p>
        <a href={`${media}/result.webp`} className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet={`${media}/result-mobile.webp`}
              width="700"
              height="390"
            />
            <img
              src={`${media}/result.webp`}
              width="1090"
              height="748"
              alt="The red proof mark appears beside Winter issue in both the Studio North sidebar and the open note."
            />
          </picture>
        </a>
        <p>
          To reuse the mark, open another note or folder’s icon picker. Under{' '}
          <strong>Custom</strong>, type <strong>Red proof</strong> in{' '}
          <strong>Search your icons</strong> and select it. There’s no need to upload the file
          again. The default name comes from the filename without its extension; use the row’s
          pencil to give it a name you’ll remember.
        </p>
      </>
    )
  },
  {
    id: 'remove-the-icon',
    title: 'Remove it from one note',
    content: (
      <p>
        Click the note’s icon again and choose <strong>Remove</strong>. The image stays in{' '}
        <strong>Custom</strong> for reuse. The trash button beside a library entry does something
        different: it deletes that image from the library and clears it from other places using it.
        Use <strong>Remove</strong> if you only want to unmark this note.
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
          <Link to="/features/add-a-cover-image">Add a cover image</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/custom-icons`}>
            Supported icon files, sync and exports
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

export function UseACustomIconPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="useACustomIcon" />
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
          <h1>Use a custom icon</h1>
          <p>
            Turn your own image into a note or folder icon in the desktop app. Upload it once, then
            pick it from your library whenever you need it.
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
