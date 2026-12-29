import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { SelectedTextAiIllustration } from '@/v2/pages/guides/SelectedTextAiIllustration'

const sections = [
  {
    id: 'select-a-passage',
    title: 'Select a passage and choose an edit',
    content: (
      <>
        <p className="mb-4">
          On desktop, open <strong>Settings → AI &amp; Agents</strong> and turn on{' '}
          <strong>Enable AI Features</strong>. In <strong>Models → Inline editing</strong>, turn on{' '}
          <strong>Enabled</strong> and choose a working provider and model.
        </p>
        <p className="mb-4">
          Before you send a request, check the whole note. The selection limits what AI can edit,
          not what it receives. If you use a remote provider, MemryNote sends the selected text and
          the rest of the note as context. If MemryNote connects to Ollama on this device and Ollama
          runs the chosen model entirely here, the request stays on this device.
        </p>
        <ol>
          <li>
            Open a note and highlight the passage you want to revise. In{' '}
            <strong>Bookshop brief</strong>, Maya selects the sentence about shelf names and leaves
            the print instruction out.
          </li>
          <li>
            Click the sparkle button labeled <strong>Edit with AI</strong> in the formatting
            toolbar, or press <kbd>Cmd+J</kbd> on macOS or <kbd>Ctrl+J</kbd> on Windows or Linux.
          </li>
          <li>
            Choose <strong>Fix Grammar</strong> for a correction, or{' '}
            <strong>Improve Writing</strong> if you want a broader rewrite.
          </li>
        </ol>
        <SelectedTextAiIllustration frame="selection" />
      </>
    )
  },
  {
    id: 'review-the-suggestion',
    title: 'Review the suggestion',
    content: (
      <>
        <p>
          Read the marked changes before deciding. Here the suggested edit changes “names changes”
          to “names change” without changing the meaning. A real suggestion may differ.
        </p>
        <SelectedTextAiIllustration frame="suggestion" />
      </>
    )
  },
  {
    id: 'keep-or-revert',
    title: 'Keep or revert the edit',
    content: (
      <>
        <ol>
          <li>
            Click <strong>Accept</strong> to keep the suggestion, or <strong>Revert</strong> to keep
            your original text.
          </li>
          <li>
            If you accepted it, reopen the note and check the revised passage. In this example, the
            separate print instruction should still say <strong>2 × 6 inches</strong>.
          </li>
        </ol>
        <SelectedTextAiIllustration frame="applied" />
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/check-spelling-and-manage-dictionary-entries">
            Check spelling and manage dictionary entries
          </Link>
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

export function EditSelectedTextWithAiPage() {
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
      <PageHead page="editSelectedTextWithAi" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Edit selected text with AI</h1>
          <p>
            Revise one passage in a desktop note, review the suggestion, and decide what to keep.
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
