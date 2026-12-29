import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { TerminalAgentIllustration } from '@/v2/pages/guides/TerminalAgentIllustration'

const docs = `${DOCS_URL}/user-guide/ai/agent-backends#read-through-the-mcp-server`
const followUp = 'Check the turn at aisle 5 on the next proof.'

const sections = [
  {
    id: 'connect-for-reads',
    title: 'Connect your terminal agent for reads',
    content: (
      <>
        <p className="mb-4">
          Use the desktop app and an HTTP MCP-compatible terminal agent on the same computer. The
          agent needs its own working model setup.
        </p>
        <ol>
          <li>Open the vault in MemryNote and leave it open.</li>
          <li>
            Open <strong>Settings → AI &amp; Agents</strong>. On the <strong>AI Assistant</strong>{' '}
            screen, turn on <strong>Enable AI Features</strong>, then open <strong>Connect</strong>{' '}
            and look for <strong>Agent MCP</strong>.
          </li>
          <li>
            Under <strong>Client config</strong>, click <strong>Claude Code</strong> to copy its
            setup command. Run it privately in your terminal. The copied command includes your
            bearer token; don’t share it.
          </li>
        </ol>
        <TerminalAgentIllustration scene="settings" />
        <p>
          For another compatible client, see the <a href={docs}>external client setup</a>. Keep{' '}
          <code>/mcp</code> at the end of the URL. After restarting MemryNote or switching vaults,
          copy the current URL and token again. If you click <strong>Rotate</strong> beside{' '}
          <strong>Bearer token</strong>, replace the token and reconnect.
        </p>
      </>
    )
  },
  {
    id: 'read-a-note',
    title: 'Read a named note',
    content: (
      <>
        <ol>
          <li>
            Start your terminal agent and name the note you want it to read. For example: “In Tide
            Books, read Bookshop brief. What size should I print the proof, and should I scale it?”
          </li>
          <li>
            Compare the reply with the note in MemryNote. The example answer is{' '}
            <strong>2 × 6 inches, no scaling</strong>.
          </li>
        </ol>
        <TerminalAgentIllustration scene="read" />
        <p className="mb-4">
          External MCP is read-only. It doesn’t know which note is open in the editor, so name the
          note and include its folder if needed.
        </p>
        <p>
          The connection to MemryNote is local, but a hosted model can receive the note text your
          agent reads. Check where your agent sends data before reading private notes.
        </p>
      </>
    )
  },
  {
    id: 'edit-with-the-cli',
    title: 'Make an optional edit with the CLI',
    content: (
      <>
        <p className="mb-4">
          The <strong>memrynote</strong> command writes to the vault directly. It is separate from
          MCP and does not show an Agent Chat approval prompt. Give shell access only to an agent
          you trust to edit that vault.
        </p>
        <ol>
          <li>
            In <strong>Settings → AI &amp; Agents → Connect</strong>, find{' '}
            <strong>Command Line</strong> below <strong>Agent MCP</strong>. Turn on{' '}
            <strong>memrynote command</strong> and choose the <strong>Default vault</strong>. The
            command uses it unless you pass <code>--vault</code>.
          </li>
          <li>
            Ask the agent for the ID of <strong>Bookshop brief</strong>. Confirm the vault, note ID
            and line to append. Ask the agent to run this command, replacing <code>NOTE_ID</code>{' '}
            with that ID:
            <pre className="my-3 whitespace-pre-wrap wrap-anywhere rounded-md border border-[var(--v2-rule)] p-3">
              <code>{`memrynote --json notes update NOTE_ID --append "${followUp}"`}</code>
            </pre>
          </li>
          <li>
            Reopen <strong>Bookshop brief</strong>. Check that the follow-up appears at the end and
            the print instructions are unchanged.
          </li>
        </ol>
        <TerminalAgentIllustration scene="edit" followUp={followUp} />
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/export-a-note-as-markdown-with-the-cli">
            Export a note as Markdown with the CLI
          </Link>
        </li>
        <li>
          <Link to="/features/ai-agent">Use Agent Chat in MemryNote</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/cli`}>Desktop command line reference</a>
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
  const readingLine = Math.max(-LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function UseAnAgentFromYourTerminalPage() {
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
      <PageHead page="useAnAgentFromYourTerminal" />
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
          <h1>Use an agent from your terminal</h1>
          <p>
            Read a note from your terminal agent through MCP. To make an edit, use the separate
            MemryNote command line.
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
