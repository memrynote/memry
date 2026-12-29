import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { OllamaIllustration } from '@/v2/pages/guides/OllamaIllustration'

const sections = [
  {
    id: 'choose-ollama',
    title: 'Choose Ollama for inline editing',
    content: (
      <>
        <p className="mb-4">
          You need MemryNote on desktop and Ollama already running on the same computer, with a
          local model that supports tool calls. You don’t need an API key for this setup.
        </p>
        <ol>
          <li>
            Open <strong>Settings → AI &amp; Agents</strong>. Turn on{' '}
            <strong>Enable AI Features</strong> if it’s off.
          </li>
          <li>
            Open the <strong>Models</strong> tab and find <strong>Inline editing</strong>. Switch on{' '}
            <strong>Enabled</strong>.
          </li>
          <li>
            In the <strong>Model</strong> row, open the provider picker and choose{' '}
            <strong>Ollama (Local)</strong>.
          </li>
        </ol>
        <OllamaIllustration frame="provider" />
      </>
    )
  },
  {
    id: 'check-the-connection',
    title: 'Select a model and check the connection',
    content: (
      <>
        <ol>
          <li>
            Check that <strong>Ollama URL</strong> is <code>http://localhost:11434/v1</code> for the
            default local port. If Ollama uses a different local port, change the address and leave
            the field to save it.
          </li>
          <li>
            In the <strong>Model</strong> row, open the model picker and select the exact tag of
            your installed model. If you only see presets or your model is missing, check that
            Ollama is running at the address you entered and has the model you want.
          </li>
          <li>
            Click <strong>Test</strong>. <strong>Connected</strong> means MemryNote could read
            Ollama’s model list. It doesn’t confirm that the selected model is installed or can run
            an inline edit.
          </li>
        </ol>
        <OllamaIllustration frame="connection" />
        <p>
          Use a model that runs locally and keep the URL pointed at your own computer. An endpoint
          on another machine receives the text you send to it.
        </p>
      </>
    )
  },
  {
    id: 'try-an-inline-edit',
    title: 'Try an inline edit',
    content: (
      <>
        <ol>
          <li>
            Open a disposable note. In the Sourdough brief example, Maya tests a copy of one
            sentence: “Jo need 400 kraft bags.”
          </li>
          <li>
            Select the sentence, open <strong>AI</strong> in the formatting toolbar, and choose{' '}
            <strong>Fix Grammar</strong>.
          </li>
          <li>
            Look for a suggested change in the editor. If you’re only testing, dismiss the
            suggestion instead of accepting it.
          </li>
        </ol>
        <p>
          If <strong>Test</strong> says <strong>Connected</strong> but there’s no suggestion, check
          the selected model tag and whether that model supports tool calls.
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
          <Link to="/features/choose-a-folder-with-local-ai-suggestions">
            Choose a folder with local AI suggestions
          </Link>
          {' — Inbox suggestions use separate settings.'}
        </li>
        <li>
          <Link to="/features/ai-agent">Explore Agent Chat</Link>
          {' — separate from inline editing.'}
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

export function RunALocalAiModelWithOllamaPage() {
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
      <PageHead page="runALocalAiModelWithOllama" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Run a local AI model with Ollama</h1>
          <p>Use Ollama on your computer to suggest edits to selected text in MemryNote desktop.</p>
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
