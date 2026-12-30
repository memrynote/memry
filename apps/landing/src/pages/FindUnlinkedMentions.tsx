import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/find-unlinked-mentions'

const sections = [
  {
    id: 'find-plain-text-mentions',
    title: 'Find plain-text mentions',
    content: (
      <>
        <ol>
          <li>
            In your desktop vault, open the regular note you want other notes to point to. Maya
            opens <strong>East Quay Library</strong>, the case study she wants Sam to try on a
            phone.
          </li>
          <li>
            Scroll below the note body and expand <strong>Unlinked mentions</strong>, below{' '}
            <strong>Backlinks</strong>. The section starts collapsed; opening it checks the vault
            for the note’s title or aliases in the body text of other notes and journal entries.
          </li>
          <li>
            Read the excerpt before linking. In <strong>Design Principles</strong>, the phone-test
            checklist names <strong>East Quay Library</strong> without linking to the case study.
            Click the source title if you need to read the full note first.
          </li>
        </ol>
        <a href={`${media}/unlinked.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/unlinked.webp`}
            width="680"
            height="152"
            alt="East Quay Library shows Design Principles under Unlinked mentions, with a Link button beside the phone-test excerpt."
          />
        </a>
        <p>
          A mention is just text. A wiki link, such as <code>[[East Quay Library]]</code>, opens the
          case study. <strong>Backlinks</strong> are incoming connections: for example,{' '}
          <strong>Winter issue</strong> already links to the case study, so it belongs in Backlinks,
          not Unlinked mentions.
        </p>
      </>
    )
  },
  {
    id: 'turn-a-mention-into-a-link',
    title: 'Turn a mention into a wiki link',
    content: (
      <>
        <ol start={4}>
          <li>
            On <strong>East Quay Library</strong>, click <strong>Link</strong> next to the excerpt
            from <strong>Design Principles</strong>. That converts the selected occurrence in the
            source note. It does not link every occurrence or edit the case study.
          </li>
          <li>
            Expand <strong>Backlinks</strong> above the mentions. If there are already links, look
            for the row that counts notes and references. <strong>Design Principles</strong> now
            appears there, not under <strong>Unlinked mentions</strong>. Open the source and click
            the new link to return to the case study.
          </li>
        </ol>
        <a href={`${media}/backlink.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/backlink.webp`}
            width="680"
            height="104"
            alt="Design Principles appears under Backlinks with the East Quay Library wiki link visible in its excerpt."
          />
        </a>
        <p>
          The link keeps your wording. If the excerpt uses an alias, the alias stays visible in the
          source note, but the link opens the note with its real title. Once a source already links
          to the target, it’s listed as a backlink even if it still contains other plain-text
          mentions.
        </p>
      </>
    )
  },
  {
    id: 'when-a-mention-does-not-show',
    title: 'When a mention doesn’t show up',
    content: (
      <ul className="space-y-2">
        <li>
          If a filter is present, switch it back to <strong>All</strong> to include notes and
          journal entries again. Use <strong>Notes</strong>, <strong>Journal</strong>, or an
          available tag to narrow the list when there are many matches.
        </li>
        <li>
          Check that the source uses the full title or an alias. MemryNote only matches names of
          three or more characters. Capitalization doesn’t matter, but part of a word doesn’t count:{' '}
          <code>plan</code> can match <strong>Plan</strong>, while <code>planning</code> won’t.
        </li>
        <li>
          Text in a code span or block, a comment, an existing link, or a URL doesn’t count. If the
          source note is locked, unlock it before converting a match.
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
          <Link to="/features/link-two-notes">Link two notes</Link>
        </li>
        <li>
          <Link to="/features/find-notes-that-link-to-this-note">
            Find notes that link to this note
          </Link>
        </li>
        <li>
          <Link to="/features/give-a-note-an-alias">Give a note an alias</Link>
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

export function FindUnlinkedMentionsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="findUnlinkedMentions" />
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
            <h1>Find unlinked mentions</h1>
            <p>
              Find where other notes mention a note by name, then turn the useful references into
              links. This workflow is available in MemryNote on desktop.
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
