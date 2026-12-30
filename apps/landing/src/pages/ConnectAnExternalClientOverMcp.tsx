import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { ExternalMcpIllustration } from '@/v2/pages/guides/ExternalMcpIllustration'

const sections = [
  {
    id: 'find-agent-mcp',
    title: 'Find Agent MCP',
    content: (
      <>
        <p className="mb-4">
          You need an open vault in MemryNote on desktop and a trusted client on the same computer.
          The client must support authenticated HTTP over Model Context Protocol (MCP).
        </p>
        <ol>
          <li>
            Open <strong>Settings → AI &amp; Agents</strong>. Turn on{' '}
            <strong>Enable AI Features</strong> if the tabs are hidden.
          </li>
          <li>
            Select <strong>Connect</strong> and find <strong>Agent MCP</strong>.{' '}
            <strong>Running</strong> means MemryNote is ready to accept connections. It does not
            mean your client is connected.
          </li>
        </ol>
        <ExternalMcpIllustration frame="settings" />
      </>
    )
  },
  {
    id: 'configure-the-client',
    title: 'Configure the client',
    content: (
      <>
        <p className="mb-4">
          The connection to MemryNote stays on this computer. The client can still send tool results
          elsewhere. Check how it handles note contents before granting access.
        </p>
        <ul className="space-y-2">
          <li>
            For Claude Code, click <strong>Claude Code</strong> under <strong>Client config</strong>
            . It copies a setup command for the current session. Use the command in your trusted
            Claude Code environment. The command contains the bearer token, so keep it private.
          </li>
          <li>
            For a different HTTP MCP client, copy the <strong>URL</strong> and{' '}
            <strong>Bearer token</strong> into its HTTP server settings. Keep <code>/mcp</code> at
            the end of the URL. Use the token for bearer authorization.
          </li>
        </ul>
        <ExternalMcpIllustration frame="mapping" />
        <p>
          After you restart MemryNote, switch vaults, or use <strong>Rotate</strong>, check both
          values in <strong>Agent MCP</strong>. Update your client settings with the current values
          and restart the client.
        </p>
      </>
    )
  },
  {
    id: 'check-a-note-read',
    title: 'Check that the client can read a note',
    content: (
      <>
        <ol>
          <li>
            Use <code>vault_search_notes</code> to find a note by title. In this example, Maya looks
            for <strong>Receipt copy</strong> for Harbor Beta.
          </li>
          <li>
            Pass the matching note’s ID to <code>vault_read_note</code>. Check the tool result for a
            detail you know is in the note. In the example, the line is{' '}
            <strong>Collect at 10:30</strong>.
          </li>
        </ol>
        <p>
          A tool list or a chat answer alone does not confirm a note read. External clients using
          the bearer token can read the open vault but can’t change it.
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
          <Link to="/features/search-the-full-text-of-your-vault">
            Search the full text of your vault
          </Link>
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
  const readingLine = window.innerHeight * 0.25
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function ConnectAnExternalClientOverMcpPage() {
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
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="connectAnExternalClientOverMcp" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/ai-agent">AI agent</Link>
          </nav>
          <h1>Connect an external client over MCP</h1>
          <p>Let a trusted client on the same computer read notes from your open desktop vault.</p>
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
