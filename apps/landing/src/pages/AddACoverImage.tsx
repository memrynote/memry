import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'open-the-cover-picker',
    title: 'Open the cover picker',
    content: (
      <>
        <p>
          Start with an editable note in the desktop app and an image file you can open on your
          computer. Maya uses a tram illustration for <strong>Lisbon by tram</strong>, her draft
          about riding the 28E from Graça to Sé. She wants the route number visible before the first
          paragraph.
        </p>
        <ol>
          <li>
            Open the note and hover around its title to reveal <strong>Add details</strong>.
          </li>
          <li>
            Click <strong>Add details</strong>, then choose <strong>Add cover</strong>.
          </li>
        </ol>
        <a href="/guides/add-a-cover-image/add-cover.webp" className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/add-a-cover-image/add-cover-mobile.webp"
              width="390"
              height="240"
            />
            <img
              src="/guides/add-a-cover-image/add-cover.webp"
              width="720"
              height="477"
              alt="The Add details menu in Lisbon by tram shows Add cover below the note’s properties."
            />
          </picture>
        </a>
        <p>
          If the note already has a cover, hover over it and choose <strong>Change cover</strong> to
          open the same picker.
        </p>
      </>
    )
  },
  {
    id: 'upload-an-image',
    title: 'Upload an image',
    content: (
      <>
        <ol start={3}>
          <li>
            In the cover picker, open the <strong>Upload</strong> tab, then click{' '}
            <strong>Upload</strong>.
          </li>
          <li>
            Choose the image file. For the tram draft, that’s <strong>Lisboa-28E.jpg</strong>.
          </li>
        </ol>
        <p>
          The picker closes and the image appears in a wide band above the title, not as a block in
          the note body. MemryNote saves a copy with the note’s attachments.
        </p>
      </>
    )
  },
  {
    id: 'frame-the-cover',
    title: 'Keep the subject in view',
    content: (
      <>
        <p>
          The cover crops the picture to fit the band. A tall illustration can lose its edges, so
          frame the part you want to see. For this draft, keep the tram’s <strong>28E</strong> sign
          in view rather than trying to fit the whole poster.
        </p>
        <ol start={5}>
          <li>
            Hover over the cover and click <strong>Reposition</strong>.
          </li>
          <li>
            Drag the image or nudge it with the arrow keys. When the sign is in view, click{' '}
            <strong>save</strong> or press <kbd>Enter</kbd>.
          </li>
        </ol>
        <a href="/guides/add-a-cover-image/reposition.webp" className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/add-a-cover-image/reposition-mobile.webp"
              width="380"
              height="106"
            />
            <img
              src="/guides/add-a-cover-image/reposition.webp"
              width="922"
              height="271"
              alt="The cover toolbar shows Drag to reposition, zoom controls, save, and cancel."
            />
          </picture>
        </a>
        <p>
          If the band is too short to show the part you want, pull its bottom edge down before
          saving. Reopen the note to check that the saved crop still sits above the title.
        </p>
        <a href="/guides/add-a-cover-image/saved.webp" className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/add-a-cover-image/saved-mobile.webp"
              width="530"
              height="418"
            />
            <img
              src="/guides/add-a-cover-image/saved.webp"
              width="922"
              height="830"
              alt="The reopened Lisbon by tram note shows the tram’s 28E sign above its title."
            />
          </picture>
        </a>
      </>
    )
  },
  {
    id: 'other-cover-options',
    title: 'Reuse or remove a cover',
    content: (
      <>
        <p>
          If another note already holds the picture, choose <strong>From note</strong> instead of
          uploading again. It uses the existing attachment without making a second copy. For color
          without an image file, pick a gradient in <strong>Washes</strong>. Washes don’t have a
          reposition control.
        </p>
        <p>
          To take the cover off, hover over it and click <strong>Remove cover (×)</strong>. This
          removes the banner, not the image file or the note’s text.
        </p>
        <p>
          These steps are for desktop notes, not journal entries or the template editor. The{' '}
          <a href={`${DOCS_URL}/user-guide/notes/cover-image#on-iphone`}>iPhone cover guide</a>{' '}
          shows where to find the controls on a touch screen.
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
          <a href={`${DOCS_URL}/user-guide/notes/attachments#image-attachments`}>
            Put an image in the note body
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/folder-view#gallery-layout`}>
            See note covers in a folder gallery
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

export function AddACoverImagePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="addACoverImage" />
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
          <h1>Add a cover image</h1>
          <p>
            Put an image above a desktop note’s title, then choose which part stays visible in the
            cover.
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
