import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'insert-code',
    title: 'Insert a code block',
    content: (
      <>
        <ol start={1}>
          <li>In a desktop note, start a new line below the paragraph the code belongs to.</li>
          <li>
            Type <kbd>/code</kbd>. When <strong>Code Block</strong> is selected, press{' '}
            <kbd>Enter</kbd>.
          </li>
        </ol>

        <a href="/guides/add-a-code-block/menu.webp" className="block cursor-zoom-in">
          <img
            src="/guides/add-a-code-block/menu.webp"
            width="666"
            height="250"
            alt="The Payment states note with /code on a new line below the instructions for the payment button."
          />
        </a>
      </>
    )
  },
  {
    id: 'add-a-snippet',
    title: 'Add the button markup',
    content: (
      <>
        <ol start={3}>
          <li>
            Type the following line into the block:{' '}
            <code>&lt;button disabled&gt;Checking payment&lt;/button&gt;</code>
          </li>
        </ol>
        <p>
          The note shows the markup as text. The team can see both the button label and the
          attribute that prevents another tap.
        </p>
      </>
    )
  },
  {
    id: 'choose-language',
    title: 'Choose the language',
    content: (
      <>
        <ol start={4}>
          <li>
            Click inside the block to show its toolbar. Open the language picker in the upper right.
          </li>
          <li>
            Choose <strong>HTML</strong> for this example.
          </li>
        </ol>
        <p>The block highlights the markup and remembers the language when you reopen the note.</p>
        <a href="/guides/add-a-code-block/saved.webp" className="block cursor-zoom-in">
          <img
            src="/guides/add-a-code-block/saved.webp"
            width="666"
            height="200"
            alt="The reopened code block shows HTML in the language picker and a disabled button labeled Checking payment."
          />
        </a>
      </>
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
          <Link to="/features/insert-blocks-with-slash-commands">
            Insert blocks with slash commands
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

export function CodeBlockPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="codeBlock" />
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
              <Link to="/features/notes">Notes</Link>
            </nav>
            <h1>Add a code block</h1>
            <p>
              Keep a code example next to the decision it explains. Jo tapped twice when the price
              disappeared, so the checkout team needs to see how the button should look while the
              bank answers.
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
