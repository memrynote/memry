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
    id: 'choose-local-storage',
    title: 'Choose local storage',
    content: (
      <>
        <p>
          Use MemryNote on macOS, Windows or Linux. You do not need an account to create a local
          vault. A vault is a folder on your computer that holds your notes and workspace data.
        </p>
        <ol>
          <li>
            On the first-run welcome screen, choose <strong>Get started</strong>.
          </li>
          <li>
            Pick a theme and the modules you want. To start with no imported notes, choose{' '}
            <strong>Skip, import later from Settings</strong> on the import screen. If you leave{' '}
            <strong>AI and agent</strong> on, setup also shows an agent step.
          </li>
          <li>
            Under <strong>Where should your notes live?</strong> choose{' '}
            <strong>Only on this Mac</strong> (<strong>Only on this computer</strong> on Windows and
            Linux). Select <strong>Continue</strong>.
          </li>
        </ol>
        <a
          href="/guides/create-a-local-markdown-vault/local-storage.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/create-a-local-markdown-vault/local-storage.webp"
            width="567"
            height="361"
            alt="In desktop setup, Only on this Mac is selected instead of Sync across my devices."
          />
        </a>
      </>
    )
  },
  {
    id: 'create-the-folder',
    title: 'Create the vault folder',
    content: (
      <ol>
        <li>
          On the final setup screen, check <strong>Notes folder</strong>. To put the new vault
          somewhere else, choose <strong>Change</strong> and select its parent folder. In this
          example, the parent is <strong>Studio North</strong> and the new vault inside it is{' '}
          <strong>My notes</strong>.
        </li>
        <li>
          Choose <strong>Open MemryNote</strong>. MemryNote creates the vault and opens it. Look for{' '}
          <strong>My notes</strong> at the top of the sidebar.
        </li>
      </ol>
    )
  },
  {
    id: 'find-your-markdown-file',
    title: 'Find your first Markdown file',
    content: (
      <>
        <ol>
          <li>
            Click <strong>New note</strong> in the sidebar. Name it{' '}
            <strong>East Quay Library photo handoff</strong> and write down the decision: Maya gives
            the ground plan its own row on the Studio North Work page and holds the steps photo
            until Lea confirms the release.
          </li>
          <li>
            Open your vault folder in your file manager. Look for{' '}
            <strong>East Quay Library photo handoff.md</strong> in <strong>My notes</strong>. It is
            a plain Markdown file, not an export. You can also reopen the note from{' '}
            <strong>Collections</strong> in MemryNote.
          </li>
        </ol>
        <a
          href="/guides/create-a-local-markdown-vault/reopened-note.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/create-a-local-markdown-vault/reopened-note.webp"
            width="1300"
            height="395"
            alt="The reopened East Quay Library note in Collections, with the ground-plan decision and the release check before sharing."
          />
        </a>
      </>
    )
  },
  {
    id: 'new-existing-or-sync',
    title: 'New vault, existing folder or sync?',
    content: (
      <ul className="space-y-2">
        <li>
          <strong>Make another local vault:</strong> In the vault picker, choose{' '}
          <strong>Create new vault</strong>. If a vault is already open, click its name in the
          sidebar and choose <strong>Create vault</strong>. Enter a new name and location.
        </li>
        <li>
          <strong>Keep the files you already have:</strong> Choose{' '}
          <strong>Use an existing folder</strong> during setup or{' '}
          <strong>Open folder as vault</strong> in the vault picker. This opens your existing notes
          rather than creating an empty vault.
        </li>
        <li>
          <strong>Bring notes from another device:</strong> <strong>Sync across my devices</strong>{' '}
          is a separate setup path that requires an account. To download a vault from an existing
          account, use <strong>Sign in</strong> on the welcome screen or{' '}
          <strong>Open from Memrynote Sync</strong> in the vault picker. To add sync to a local
          vault later, go to <strong>Settings → Account</strong>.
        </li>
      </ul>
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
          <a href={`${DOCS_URL}/guide/first-run#computers-that-already-have-vaults`}>
            Open a folder you already have
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/sync/linking-devices`}>Link another device</a>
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

export function CreateLocalMarkdownVaultPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="createLocalMarkdownVault" />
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
            <h1>Create a local Markdown vault</h1>
            <p>
              Start a vault in a folder you choose, without signing in. Then create a note and find
              its Markdown file on your computer.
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
