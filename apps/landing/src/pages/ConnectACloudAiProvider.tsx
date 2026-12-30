import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { CloudAiProviderIllustration } from '@/v2/pages/guides/CloudAiProviderIllustration'

const sections = [
  {
    id: 'choose-a-provider',
    title: 'Choose a cloud provider',
    content: (
      <>
        <p className="mb-4">
          You need a desktop vault, internet access, and a provider API key with access to a model
          that supports tool calling. This setup is for <strong>Inline editing</strong>, not Agent
          Chat, on-device search, or voice transcription.
        </p>
        <ol>
          <li>
            Open <strong>Settings → AI &amp; Agents</strong>. Turn on{' '}
            <strong>Enable AI Features</strong> if the tabs are hidden.
          </li>
          <li>
            Under <strong>Models → Inline editing</strong>, turn on <strong>Enabled</strong>. If
            your desktop build has a <strong>Providers</strong> tab instead, open{' '}
            <strong>Providers → Inline editing</strong>.
          </li>
          <li>
            In the <strong>Model</strong> row, choose the provider that issued your key:{' '}
            <strong>OpenAI</strong>, <strong>Anthropic</strong>, or <strong>Google Gemini</strong>.
          </li>
          <li>
            Choose a model your account can use. A model appearing in the picker does not prove your
            key can use it.
          </li>
        </ol>
        <CloudAiProviderIllustration frame="provider" />
      </>
    )
  },
  {
    id: 'save-your-key',
    title: 'Save your API key',
    content: (
      <>
        <p className="mb-4">
          Paste the key into <strong>API Key</strong> in settings, then leave the field to save it.
          Do not paste the key into a note, chat, or screenshot.
        </p>
        <p>
          In the December 17 desktop release, the field says{' '}
          <strong>Stored locally, sent only to the provider</strong>. This version saves the key in
          the local vault settings. Builds that say{' '}
          <strong>Stored in your OS keychain, sent only to the provider</strong> save it in the
          operating system’s keychain instead. The field masks the key by default.
        </p>
        <CloudAiProviderIllustration frame="key" />
      </>
    )
  },
  {
    id: 'check-the-setup',
    title: 'Check the setup',
    content: (
      <>
        <ul className="mb-4 space-y-2">
          <li>
            <strong>Models tab (December 17 desktop release):</strong> Click <strong>Test</strong>.
            For these three providers, <strong>Connected</strong> means the local helper is running.
            It does not check provider reachability, key validity, or model access.
          </li>
          <li>
            <strong>Providers tab (Tauri builds):</strong> <strong>Test</strong> sends the saved key
            to the provider to retrieve its model list. Success means the provider returned a
            readable list. It does not test an edit with the selected model.
          </li>
        </ul>
        <p className="mb-4">
          A cloud edit sends the request, including editor text and context, straight to the
          selected provider. It does not go through MemryNote sync. Try it first in a disposable
          note with no private material.
        </p>
        <p>
          In a sample note, type “East Quay Library is open until 6 on weekdays. On Saturdays, it
          closes at 2.” Select both sentences and open <strong>AI</strong> in the formatting
          toolbar. Choose <strong>Summarize</strong>. If a proposed edit appears, the selected model
          answered the request. Click <strong>Revert</strong> to restore the original text.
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
          <a href={`${DOCS_URL}/user-guide/ai/inline-menu`}>Use the inline AI menu</a>
        </li>
        <li>
          <Link to="/features/suggest-tag-field-values-with-ai">
            Suggest tag field values with AI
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

export function ConnectACloudAiProviderPage() {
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
      <PageHead page="connectACloudAiProvider" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Connect a cloud AI provider</h1>
          <p>Use OpenAI, Anthropic, or Google Gemini for inline edits in MemryNote on desktop.</p>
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
