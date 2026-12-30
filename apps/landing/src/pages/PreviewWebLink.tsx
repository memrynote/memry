import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const resizeTextUrl = 'https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html'

const sections = [
  {
    id: 'paste-a-web-address',
    title: 'Paste a web address',
    content: (
      <>
        <p>
          Use the desktop app with an editable note and an internet connection to load page details.
          For example, Maya wants to keep the text-resize reference beside her Studio North design
          rules. She adds the <a href={resizeTextUrl}>W3C guidance on resizing text</a> to her{' '}
          <strong>Design Principles</strong> note.
        </p>
        <ol>
          <li>Copy just the web address, without any surrounding text.</li>
          <li>
            Click where the reference belongs in the note body. Paste with <kbd>⌘</kbd> +{' '}
            <kbd>V</kbd> on Mac or <kbd>Ctrl</kbd> + <kbd>V</kbd> on Windows and Linux.
          </li>
          <li>
            In <strong>Paste as</strong>, choose <strong>Mention</strong>. The address becomes a
            compact link that sits on the same line as your text.
          </li>
        </ol>
        <a href="/guides/preview-a-web-link/paste-as.webp" className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/preview-a-web-link/paste-as-mobile.webp"
              width="340"
              height="220"
            />
            <img
              src="/guides/preview-a-web-link/paste-as.webp"
              width="860"
              height="588"
              alt="The Paste as menu beside the W3C address offers Mention, Bookmark, and URL."
            />
          </picture>
        </a>
      </>
    )
  },
  {
    id: 'hover-to-preview',
    title: 'Hover to preview the page',
    content: (
      <>
        <ol start={4}>
          <li>
            Hold the pointer over the mention without clicking. The preview opens beside the link,
            so you can check the source without leaving your note.
          </li>
        </ol>
        <a href="/guides/preview-a-web-link/hover.webp" className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet="/guides/preview-a-web-link/hover-mobile.webp"
              width="508"
              height="210"
            />
            <img
              src="/guides/preview-a-web-link/hover.webp"
              width="860"
              height="588"
              alt="The inline W3C mention opens a preview titled Resize Text with w3.org underneath."
            />
          </picture>
        </a>
        <p>
          Look for the site and page title. A description or image can appear if the site supplies
          one. If MemryNote cannot fetch the details, you may see only information from the address,
          such as the domain.
        </p>
        <p>
          The mention saves the address, not a copy of the page. When you reopen the app, the
          mention can show the domain first while it looks up the page details again.
        </p>
      </>
    )
  },
  {
    id: 'choose-a-bookmark',
    title: 'Give the link its own block',
    content: (
      <p>
        Choose <strong>Bookmark</strong> in <strong>Paste as</strong> if the reference is worth
        scanning on its own. MemryNote adds a separate block below the current paragraph. Choose{' '}
        <strong>URL</strong> instead if you want to keep the web address as an ordinary link.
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
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link two notes</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/editing#link-previews`}>
            How link previews are saved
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

export function PreviewWebLinkPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="previewWebLink" />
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
          <h1>Preview a web link</h1>
          <p>
            Turn a web address in a desktop note into a link you can preview without opening another
            tab.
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
