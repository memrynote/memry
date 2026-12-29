import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/open-an-existing-folder-as-a-vault'

const sections = [
  {
    id: 'choose-your-existing-folder',
    title: 'Choose your existing folder',
    content: (
      <>
        <p>
          Maya already has a <strong>Studio North</strong> folder of Markdown notes. She wants to
          find the website brief and check which case study goes first, without copying the folder
          into a new vault. You can do this in the desktop app on Mac, Windows or Linux without an
          account. Choose a folder you can read and write.
        </p>
        <ol>
          <li>
            On your first launch, click <strong>Get started</strong> and continue through setup. On{' '}
            <strong>Bring your notes</strong>, choose{' '}
            <strong>Skip, import later from Settings</strong>: opening the folder in place is
            separate from copying notes from another app.
          </li>
          <li>
            On <strong>Where should your notes live?</strong>, choose{' '}
            <strong>Only on this Mac</strong> or <strong>Only on this computer</strong>, then click{' '}
            <strong>Continue</strong>.
          </li>
          <li>
            On <strong>Your space is ready</strong>, click <strong>Use an existing folder</strong>{' '}
            beside <strong>Notes folder</strong>. Select the folder itself, not a Markdown file or
            the folder above it. Check the path, then click <strong>Open MemryNote</strong>.
          </li>
        </ol>
      </>
    )
  },
  {
    id: 'from-the-vault-picker',
    title: 'If you already have a vault',
    content: (
      <p>
        In the vault picker, select <strong>Open folder as vault</strong>. You can also click the
        current vault name at the top of the sidebar and choose{' '}
        <strong>Open folder as vault</strong> from that menu. <strong>Create new vault</strong> in
        the picker (or <strong>Create vault</strong> in the sidebar menu) is for starting a separate
        folder instead.
      </p>
    )
  },
  {
    id: 'find-an-existing-note',
    title: 'Find an existing note',
    content: (
      <>
        <ol>
          <li>
            Check the vault name in the sidebar. Then click its search icon and type the title of a
            Markdown file you know is in that folder, such as{' '}
            <strong>Website Redesign Brief</strong>.
          </li>
          <li>
            Choose the result under <strong>Notes</strong> and click <strong>Open note</strong>.
            Check that the note contains the text you expect. In Maya’s brief, the first delivery is
            the East Quay Library case study.
          </li>
        </ol>
        <a href={`${media}/indexed-brief.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/indexed-brief.webp`}
            width="830"
            height="281"
            alt="Searching for Website Redesign Brief finds the existing note under Notes and previews its Goal and Scope."
          />
        </a>
        <a href={`${media}/opened-brief.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/opened-brief.webp`}
            width="1040"
            height="685"
            alt="The Website Redesign Brief is open in the Studio North vault, showing its existing project, goal and scope."
          />
        </a>
      </>
    )
  },
  {
    id: 'what-stays-on-disk',
    title: 'What stays on disk',
    content: (
      <>
        <p>
          MemryNote indexes the Markdown files where they are and adds a hidden <code>.memry</code>{' '}
          folder for its local data, including the search index. You don’t need to import a second
          copy of the notes. This is a working vault, not a read-only preview: later edits save in
          the folder you opened.
        </p>
        <p>
          Opening an Obsidian vault for the first time can offer to open a copy instead. See{' '}
          <a href={`${DOCS_URL}/user-guide/tasks/import-obsidian#opening-an-obsidian-vault`}>
            Opening an Obsidian vault
          </a>{' '}
          for those choices.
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
          <Link to="/features/create-a-local-markdown-vault">Create a local Markdown vault</Link>
        </li>
        <li>
          <Link to="/features/search-the-full-text-of-your-vault">
            Search the full text of your vault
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

export function OpenAnExistingFolderAsAVaultPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="openAnExistingFolderAsAVault" />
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
            <h1>Open an existing folder as a vault</h1>
            <p>
              Open a folder that already contains Markdown notes. Keep the files where they are and
              find them in MemryNote without creating a blank vault.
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
