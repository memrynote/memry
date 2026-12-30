import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

function GuideShot({
  file,
  width,
  height,
  alt
}: {
  file: string
  width: number
  height: number
  alt: string
}) {
  const src = `/guides/check-spelling-and-manage-dictionary-entries/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width={width} height={height} alt={alt} />
    </a>
  )
}

const sections = [
  {
    id: 'turn-on-spell-check',
    title: 'Turn on spell check',
    content: (
      <>
        <ol>
          <li>
            In the MemryNote desktop app, open <strong>Settings</strong> and choose{' '}
            <strong>Editor</strong>.
          </li>
          <li>
            Under <strong>Spelling</strong>, turn on <strong>Check spelling</strong>. It’s off by
            default.
          </li>
          <li>Return to an editable note and write in the body.</li>
        </ol>
        <GuideShot
          file="settings"
          width={708}
          height={362}
          alt="Editor settings with Check spelling turned on under Spelling."
        />
        <p>
          A spelling underline is a prompt to review the word, not an automatic correction. The note
          and journal editors both use this setting. The steps below show a note.
        </p>
      </>
    )
  },
  {
    id: 'correct-a-typo',
    title: 'Correct a typo',
    content: (
      <>
        <p>
          Maya is checking her <strong>Lisbon by tram</strong> draft against her itinerary before
          she sends it to Sam. In her line about when to ride up to Graça, she typed{' '}
          <strong>mornign</strong> instead of <strong>morning</strong>.
        </p>
        <ol>
          <li>Right-click directly on the flagged word in the note body.</li>
          <li>
            Choose <strong>morning</strong> from the suggestions at the top of the menu. Only the
            word you clicked changes.
          </li>
        </ol>
        <GuideShot
          file="correction"
          width={665}
          height={530}
          alt="The right-click menu for mornign offers morning as a replacement in Maya’s Lisbon draft."
        />
        <p>
          If the menu shows <strong>No suggestions</strong>, or none of the suggestions fit the
          sentence, close the menu and edit the word yourself.
        </p>
        <GuideShot
          file="result"
          width={695}
          height={755}
          alt="The reopened Lisbon by tram note says morning and still links to Lisbon Itinerary."
        />
      </>
    )
  },
  {
    id: 'add-a-word-to-the-dictionary',
    title: 'Keep a word you meant to write',
    content: (
      <>
        <p>
          A flagged word can be right. Sam recommended a <strong>galão</strong>, a Portuguese
          coffee, at the counter in Maya’s draft. If your dictionary doesn’t recognize a word you
          use regularly, you can teach it that spelling.
        </p>
        <ol>
          <li>Check that the word is spelled the way you want it.</li>
          <li>
            Right-click the word and choose <strong>Add to dictionary</strong>. This keeps the text
            as written and asks your platform’s personal dictionary to recognize the word in future
            checks, including in other notes on this computer.
          </li>
        </ol>
        <GuideShot
          file="dictionary"
          width={665}
          height={329}
          alt="The menu for galão offers replacements and the Add to dictionary action."
        />
        <p>
          Adding a word changes the computer’s personal dictionary, not the vault. It doesn’t sync
          with your notes. MemryNote doesn’t have a list for editing or removing learned words. If
          you add a word by mistake, check your system’s dictionary tools. Turning spell check off
          only hides the spelling marks; it doesn’t remove entries.
        </p>
      </>
    )
  },
  {
    id: 'check-platform-limits',
    title: 'Check which dictionary you’re using',
    content: (
      <>
        <p>
          These steps are for desktop, not the mobile keyboard. MemryNote has no per-note spelling
          language. A word can be flagged on one computer and accepted on another.
        </p>
        <ul>
          <li>
            <strong>macOS:</strong> Uses your first spelling language. It doesn’t switch languages
            as you write.
          </li>
          <li>
            <strong>Windows:</strong> Tries the Windows dictionary for your locale, then its base
            language, then US English if available.
          </li>
          <li>
            <strong>Linux:</strong> Needs Enchant 2 and a compatible dictionary, such as Hunspell or
            Aspell. It tries your system locale and falls back to US English if available. Without a
            usable dictionary, the setting shows no spelling marks and the menu has no spelling
            entries. Words you add go to your personal Enchant word list.
          </li>
        </ul>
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
          <a href={`${DOCS_URL}/user-guide/notes/wiki-links`}>Link a note to its source</a>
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

export function CheckSpellingAndManageDictionaryEntriesPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="checkSpellingAndManageDictionaryEntries" />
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
          <h1>Check spelling and manage dictionary entries</h1>
          <p>
            Correct typos in your desktop notes without losing the names and words you meant to use.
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
