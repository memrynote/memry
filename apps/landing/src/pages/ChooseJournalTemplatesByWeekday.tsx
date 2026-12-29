import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'set-the-default',
    title: 'Set the everyday template',
    content: (
      <>
        <p>
          Maya uses <strong>Daily Reflection</strong> on most days. On Fridays she needs a place to
          decide what to carry into the next week. In her Harbor checkout review, that means noting
          whether a rider on a slow connection knows to wait for the receipt, and asking Nina to
          check the two-pass order before sign-off.
        </p>
        <ol>
          <li>
            In the desktop app, right-click <strong>Journal</strong> in the sidebar and choose{' '}
            <strong>Journal Settings…</strong>.
          </li>
          <li>
            Under <strong>Default template</strong>, open <strong>Template</strong> and choose{' '}
            <strong>Daily Reflection</strong>. You can use a built-in template like this one or
            select a template you’ve already made.
          </li>
        </ol>
        <p>
          Start with the prompts you want most often. You only need to set weekdays that should
          start differently.
        </p>
      </>
    )
  },
  {
    id: 'set-a-weekday-template',
    title: 'Give Friday its own template',
    content: (
      <>
        <ol start={3}>
          <li>
            In the <strong>Use a different template per day</strong> row, click the count next to
            the chevron to expand the weekday list.
          </li>
          <li>
            In the <strong>Friday</strong> row, choose <strong>Weekly Review</strong>. Leave the
            other days on <strong>Use default</strong> for this example. Their rows show{' '}
            <strong>Default · Daily Reflection</strong>, while Friday shows{' '}
            <strong>Weekly Review</strong>.
          </li>
        </ol>
        <a
          href="/guides/choose-journal-templates-by-weekday/weekday-settings.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/choose-journal-templates-by-weekday/weekday-settings.webp"
            width="732"
            height="592"
            alt="Journal settings show Daily Reflection as the default. Friday is set to Weekly Review, and the other six days read Default · Daily Reflection."
          />
        </a>
        <p>
          An explicit choice applies every week on that weekday. Collapsing the list doesn’t turn it
          off. Changing the first day of the week only moves the rows; Friday keeps its template.
        </p>
        <p>
          To return Friday to the shared template, select <strong>Use default</strong> in its row.
          It follows the current default, so you don’t have to update it again when that default
          changes.
        </p>
      </>
    )
  },
  {
    id: 'check-a-new-entry',
    title: 'Check a new entry',
    content: (
      <>
        <ol start={5}>
          <li>
            Open <strong>Journal</strong>. Click the month name in the date breadcrumb and choose a
            Friday with no entry yet. For a date in a different year, use the year in the breadcrumb
            first.
          </li>
        </ol>
        <p>
          Maya’s new January 1 entry starts with <strong>Weekly Review</strong>. Under{' '}
          <strong>Next Week’s Focus</strong>, she records the two-pass check and links to{' '}
          <strong>Checkout review</strong>.
        </p>
        <a
          href="/guides/choose-journal-templates-by-weekday/friday-review.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/choose-journal-templates-by-weekday/friday-review.webp"
            width="720"
            height="785"
            loading="lazy"
            alt="Friday, January 1 opens with Weekly Review. Under Next Week’s Focus, Maya links to Checkout review and asks Nina to check the two-pass order."
          />
        </a>
        <ol start={6}>
          <li>
            Open a Thursday with no entry yet. It starts with <strong>Daily Reflection</strong>{' '}
            because Thursday uses the default.
          </li>
        </ol>
        <a
          href="/guides/choose-journal-templates-by-weekday/thursday-default.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/choose-journal-templates-by-weekday/thursday-default.webp"
            width="720"
            height="692"
            loading="lazy"
            alt="Thursday, December 24 opens with Daily Reflection. Maya notes that she replayed the ferry checkout on a slow connection."
          />
        </a>
        <p>
          The rule uses the weekday of the date you open, not today’s weekday. It works for past or
          future dates that don’t have an entry. If a Friday already has an entry, opening it brings
          back what was saved. Changing the template won’t replace that writing or add prompts to
          it.
        </p>
        <a
          href="/guides/choose-journal-templates-by-weekday/existing-entry.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/choose-journal-templates-by-weekday/existing-entry.webp"
            width="720"
            height="628"
            loading="lazy"
            alt="Maya’s existing Friday, December 18 entry still shows her original checkout notes for Nina, without the Weekly Review prompts."
          />
        </a>
      </>
    )
  },
  {
    id: 'when-no-template-applies',
    title: 'When no template is inserted',
    content: (
      <ul>
        <li>
          <strong>Default · none:</strong> The day inherits no template. Choose one in the default
          picker to give all inheriting days a starting template, or set just the day you want.
        </li>
        <li>
          <strong>Deleted template:</strong> The weekday still points at a template that isn’t
          available. A new entry on that day doesn’t get the default instead. Choose a replacement
          in that row or select <strong>Use default</strong> to restore the fallback.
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
          <Link to="/features/create-a-note-template">Create a note template</Link>
        </li>
        <li>
          <Link to="/features/use-variables-in-templates">Use variables in templates</Link>
        </li>
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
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
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const anchorOffset = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart)
    const anchorLine = anchorOffset - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > anchorLine) break
    current = id
  }
  return current
}

export function ChooseJournalTemplatesByWeekdayPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="chooseJournalTemplatesByWeekday" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/journal">Journal</Link>
          </nav>
          <h1>Choose journal templates by weekday</h1>
          <p>
            Start new Friday entries with a weekly review and keep your everyday prompts on the
            other days in MemryNote on desktop.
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
