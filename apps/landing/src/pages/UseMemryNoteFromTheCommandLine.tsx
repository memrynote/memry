import '@/v2/v2.css'
import '@/v2/pages/guides/cli-terminal-illustration.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

function TerminalIllustration({ command }: { command: string }) {
  return (
    <figure className="cli-terminal-illustration" dir="ltr">
      <figcaption>Terminal illustration · Input not run</figcaption>
      <pre>
        <span aria-hidden="true">›</span>
        <code>{command}</code>
      </pre>
    </figure>
  )
}

const sections = [
  {
    id: 'set-up-the-terminal-command',
    title: 'Set up the terminal command',
    content: (
      <>
        <p className="mb-4">
          You need MemryNote for macOS, Windows, or Linux and an existing vault.
        </p>
        <ol>
          <li>
            Open your vault in MemryNote and go to <strong>Settings → AI &amp; Agents</strong>. The{' '}
            <strong>Connect</strong> tab only appears when <strong>Enable AI Features</strong> is
            on. Turn it on if needed, then open <strong>Connect</strong>.
          </li>
          <li>
            Under <strong>Command Line</strong>, turn on <strong>memrynote command</strong>.
          </li>
          <li>
            Choose the <strong>Default vault</strong> you want the terminal to use. If you have only
            one registered vault, the CLI can select it without a default.
          </li>
          <li>Open a new terminal window so it can pick up the command.</li>
        </ol>
        <p>
          If the terminal can’t find <code>memrynote</code>, check that{' '}
          <strong>memrynote command</strong> is on. If the setting shows a <code>PATH</code>{' '}
          warning, add the directory it lists to your <code>PATH</code>. Then reopen the terminal.
        </p>
      </>
    )
  },
  {
    id: 'vault-status',
    title: 'Check the selected vault',
    content: (
      <ol start={5}>
        <li>
          Enter the command below. <code>--json</code> requests a format scripts can read. Check
          that the <code>path</code> field points to the folder you meant to open. If it doesn’t,
          change the <strong>Default vault</strong> before continuing.
          <TerminalIllustration command="memrynote --json vault status" />
        </li>
      </ol>
    )
  },
  {
    id: 'read-receipt',
    title: 'Read an existing note',
    content: (
      <ol start={6}>
        <li>
          Replace the example with the Markdown file’s path relative to your vault. Keep the quotes
          if the path contains spaces. In Maya’s example, <strong>Receipt copy</strong> is in{' '}
          <strong>Harbor</strong>; Jo needs its pickup time.
          <TerminalIllustration command={'memrynote --json notes get "Harbor/Receipt copy.md"'} />
          <p>
            When the note is found, its record includes a <code>content</code> field with the note
            body. This command doesn’t edit the note. If the result is <code>null</code>, check the
            vault and the file path.
          </p>
        </li>
      </ol>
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
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
        <li>
          <Link to="/features/export-a-note-as-markdown-with-the-cli">
            Export a note as Markdown with the CLI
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

export function UseMemryNoteFromTheCommandLinePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  useEffect(() => {
    const section = sections.find(({ id }) => window.location.hash === `#${id}`)
    const target = section && document.getElementById(section.id)
    if (target) scrollToLandingTarget(target, { immediate: true })
  }, [])

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="useMemryNoteFromTheCommandLine" />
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
              <Link to="/cli">Command line (CLI)</Link>
            </nav>
            <h1>Use MemryNote from the command line</h1>
            <p>
              Check which vault your terminal opens, then read an existing note without opening a
              MemryNote window.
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
