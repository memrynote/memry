import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { AgentChatIllustration } from '@/v2/pages/guides/AgentChatIllustration'

const sections = [
  {
    id: 'enable-agent-chat',
    title: 'Enable Agent Chat',
    content: (
      <ol>
        <li>
          Open your vault in the desktop app. In <strong>Settings → AI Assistant</strong>, turn on{' '}
          <strong>Enable AI Features</strong> if it’s off.
        </li>
        <li>
          Open the right sidebar and select <strong>Agent</strong>. If you see the disclosure, read
          it and choose <strong>Enable Agent chat</strong> to continue.
        </li>
      </ol>
    )
  },
  {
    id: 'create-a-conversation',
    title: 'Create a conversation',
    content: (
      <>
        <ol>
          <li>
            In the <strong>Agent</strong> header, click the plus icon labeled{' '}
            <strong>New conversation</strong>. On Windows, open <strong>More agent actions</strong>{' '}
            (the three dots) first.
          </li>
          <li>
            Look for <strong>New conversation</strong> above the message area. The chat already
            exists, even though you haven’t sent a prompt. In this example, Maya starts a chat
            beside <strong>Receipt copy</strong> so she can come back to the Oak Bakery wording.
          </li>
        </ol>
        <AgentChatIllustration frame="create" />
      </>
    )
  },
  {
    id: 'reopen-the-conversation',
    title: 'Reopen the conversation',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Conversation history</strong> in the Agent header. On Windows, find it
            under <strong>More agent actions</strong>.
          </li>
          <li>
            Select <strong>New conversation</strong> to reopen it. A check mark in the menu shows
            which chat is active.
          </li>
        </ol>
        <AgentChatIllustration frame="history" />
        <p>
          If Agent Chat says this device can’t unlock the vault, the conversation won’t be saved
          when you close the app.
        </p>
      </>
    )
  },
  {
    id: 'sending-a-message',
    title: 'Sending a message is separate',
    content: (
      <p>
        You can create and reopen the chat offline without setting up a model. To get a reply, set
        up a supported CLI backend with provider access or connect an OpenAI-compatible chat model.
        The local search embedding model can’t answer chat prompts.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href="https://docs.memrynote.com/user-guide/ai/agent-mcp#agent-chat">
            Agent Chat setup
          </a>
        </li>
        <li>
          <a href="https://docs.memrynote.com/user-guide/ai/agent-backends">
            Compare agent backends
          </a>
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

export function StartAnAgentChatPage() {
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
      <PageHead page="startAnAgentChat" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/ai-agent">AI Agent</Link>
          </nav>
          <h1>Start an agent chat</h1>
          <p>
            Create a new Agent conversation in MemryNote on desktop and reopen it without sending a
            message.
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
