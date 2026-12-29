import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'write-a-placeholder',
    title: 'Put a variable in the template body',
    content: (
      <>
        <p>
          Maya keeps each round of the Studio North print proof in a separate note. One template
          gives them the same review prompts without making her retype each proof’s name.
        </p>
        <ol>
          <li>
            Open a vault in the desktop app. In <strong>Settings</strong>, find{' '}
            <strong>Templates</strong> (under <strong>Editor</strong> if it isn’t a separate
            section). Start a new template and call it <strong>Print proof review</strong>.
          </li>
          <li>
            In the editor body, type <code>{'Proof: {{title}}'}</code>. Use two braces on each side,
            with no spaces inside. Add lines for the decision, the checks, and the handoff.
          </li>
          <li>
            Click <strong>Create Template</strong>. The template name identifies it in the picker;
            the variable goes in the body, not in the name or a property.
          </li>
        </ol>
        <a
          href="/guides/use-variables-in-templates/template-body.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/use-variables-in-templates/template-body.webp"
            width="850"
            height="270"
            alt="The saved Print proof review template shows the literal placeholder {{title}} on its Proof line."
          />
        </a>
      </>
    )
  },
  {
    id: 'insert-and-check',
    title: 'Insert it and check the result',
    content: (
      <>
        <ol start={4}>
          <li>
            Open a note titled <strong>Winter issue — folded proof</strong> and place the cursor on
            a blank line below the existing text.
          </li>
          <li>
            Type <code>/Print proof review</code> and choose <strong>Print proof review</strong>{' '}
            under <strong>Templates</strong>.
          </li>
          <li>
            Check that the inserted line reads <strong>Proof: Winter issue — folded proof</strong>.
            The existing text stays in place. Fill in the checks for this round, such as moving the
            credit away from the gutter and scanning the code on paper before Lea signs off.
          </li>
        </ol>
        <a
          href="/guides/use-variables-in-templates/insert-picker.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/use-variables-in-templates/insert-picker.webp"
            width="725"
            height="413"
            alt="The slash search offers Print proof review under Templates, below the folded proof’s original text."
          />
        </a>
        <a
          href="/guides/use-variables-in-templates/proof-result.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/use-variables-in-templates/proof-result.webp"
            width="725"
            height="474"
            alt="Proof: Winter issue — folded proof appears below the original red-layout decision and reference links."
          />
        </a>
        <p>
          The result is ordinary note text. Renaming the note later won’t rewrite that line, and
          editing it won’t change the template. Reopen the template and you’ll still see{' '}
          <code>{'{{title}}'}</code>, ready for the next proof.
        </p>
        <p>
          Use insertion to keep what you’ve already written. <strong>Apply Template</strong>{' '}
          replaces the body instead; it also fills <code>{'{{title}}'}</code> from the current note.
        </p>
      </>
    )
  },
  {
    id: 'journal-variables',
    title: 'Use dates and prompts in the journal',
    content: (
      <>
        <p>
          On desktop, a template can also fill in details when it starts a new journal entry. Only
          the title fills in when you insert the same template into an ordinary note.
        </p>
        <ul className="list-disc space-y-2 ps-5">
          <li>
            <code>{'{{date}}'}</code> uses the journal day in your locale.
          </li>
          <li>
            <code>{'{{date:YYYY-MM-DD}}'}</code> uses a fixed year-month-day format. For day first,
            write <code>{'{{date:DD.MM.YYYY}}'}</code>.
          </li>
          <li>
            <code>{'{{day-of-week}}'}</code> writes the day’s full name, such as Monday.
          </li>
          <li>
            <code>{'{{time}}'}</code> uses the time the entry starts, even if you open a different
            calendar day.
          </li>
          <li>
            <code>{'{{title}}'}</code> uses the journal day as <code>YYYY-MM-DD</code>.
          </li>
          <li>
            <code>{'{{random-line:Note title}}'}</code> picks a line from another note. Use the
            note’s title without wiki-link brackets. It skips blank lines and headings. If there’s
            no matching note with a usable line, the token stays as written.
          </li>
        </ul>
        <p>
          In journal settings, pick a <strong>Default template</strong>, then open a day that
          doesn’t have an entry yet. If that weekday already has its own template, it takes
          precedence. Changing the default won’t rewrite earlier entries.
        </p>
        <a
          href="/guides/use-variables-in-templates/journal-result.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/use-variables-in-templates/journal-result.webp"
            width="615"
            height="295"
            alt="The journal fills in December 29, Tuesday, the time, and a paper check. The placeholder for a missing source stays as written."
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
          <Link to="/features/create-a-note-template">Create a note template</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/templates#inserting-a-template-at-the-cursor`}>
            Insert template content without replacing a note
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/journal/templates-settings`}>
            Choose a default journal template
          </a>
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
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function UseVariablesInTemplatesPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="useVariablesInTemplates" />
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
          <h1>Use variables in templates</h1>
          <p>
            Write a template once and let MemryNote fill in the note title each time you use it. In
            the desktop journal, a template can also fill in the date and pick a prompt.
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
