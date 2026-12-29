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
    id: 'spot-an-unresolved-link',
    title: 'Spot an unresolved wiki link',
    content: (
      <>
        <p>
          Open the note containing the link in MemryNote on desktop. A wiki link, written as{' '}
          <code>[[Note title]]</code> in Markdown, points to something in your vault. In the note
          editor and Journal, an unresolved wiki link has a muted color and a dashed underline.
          Hover over it to see <strong>Not found — click to create</strong> and the target name.
        </p>
        <p>
          In <strong>Homepage Ideas</strong>, Maya needs the East Quay Library case study to check
          which photo Lea has to clear. The link says <strong>East Quay Libray</strong>, but the
          case study already exists as <strong>East Quay Library</strong>. The warning tells Maya
          the link cannot find its target, not that the case study is gone.
        </p>
        <a
          href="/guides/find-and-repair-broken-links/unresolved-wiki-link.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/find-and-repair-broken-links/unresolved-wiki-link.webp"
            width="680"
            height="249"
            alt="In Homepage Ideas, the dashed East Quay Libray link shows a Not found message."
          />
        </a>
        <p>
          If the text on screen is a label such as “the case study,” put the cursor immediately
          beside the link to see its Markdown. In <code>[[Title|label]]</code>, check the title
          before <code>|</code>, not the words displayed in the sentence.
        </p>
      </>
    )
  },
  {
    id: 'point-to-the-existing-note',
    title: 'Point to the existing note',
    content: (
      <>
        <ol>
          <li>
            Look for the intended note in the vault before creating anything. If clicking the broken
            link brought up <strong>Create note?</strong>, choose <strong>Cancel</strong>.
          </li>
          <li>
            In the note where the link appears, right-click the broken link and choose{' '}
            <strong>Edit Link</strong>. Replace the misspelled title inside the brackets with{' '}
            <strong>East Quay Library</strong>, then choose that note from the suggestions. If
            several notes share a title, check the folder shown beneath each match.
          </li>
          <li>
            Click the corrected link. It should open <strong>East Quay Library</strong>, where Maya
            can read the instruction to hold the first picture until Lea confirms the release.
          </li>
        </ol>
        <a
          href="/guides/find-and-repair-broken-links/repaired-destination.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/find-and-repair-broken-links/repaired-destination.webp"
            width="675"
            height="545"
            alt="East Quay Library is open at the ordered list. The note says to wait for Lea to confirm the release."
          />
        </a>
        <p>
          If a link opens the right note but misses the section you expected, the note is not
          missing. Edit the heading after <code>#</code> to point to the current section.
        </p>
      </>
    )
  },
  {
    id: 'create-only-if-it-is-new',
    title: 'Create only if it is a new note',
    content: (
      <>
        <p>
          If you deliberately linked to a note you have not written yet, click the link and choose{' '}
          <strong>Create</strong> in <strong>Create note?</strong>. MemryNote opens a new note with
          that title. Go back to the source and follow the link again to check that it now opens the
          new note.
        </p>
        <p>
          <strong>Create</strong> does not bring back the contents of a missing note. If you
          expected to find existing work, cancel and look for it before making a replacement. A link
          to an unwritten journal day is different too: clicking it opens that day in Journal
          instead of creating a note.
        </p>
        <a
          href="/guides/find-and-repair-broken-links/create-note-confirmation.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/find-and-repair-broken-links/create-note-confirmation.webp"
            width="568"
            height="207"
            alt="The Create note dialog names the misspelled target, East Quay Libray, and offers Cancel and Create."
          />
        </a>
      </>
    )
  },
  {
    id: 'check-a-web-address',
    title: 'Check a web address separately',
    content: (
      <>
        <p>
          An <code>https://</code> link points to a website, not a note in your vault. The dashed
          underline is not a check for unavailable web pages. If a site does not open, check the
          address in your browser and confirm the replacement with the site or the person who shared
          it.
        </p>
        <p>
          Once you have the correct URL, choose <strong>Edit link</strong> in the web link toolbar,
          replace the address, and press <kbd>Enter</kbd>. Open it again to verify the page it
          reaches. Changing the address in your note does not restore a page the website has
          removed.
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
          <Link to="/features/link-two-notes">Link two notes and use backlinks</Link>
        </li>
        <li>
          <Link to="/features/link-to-a-specific-heading">Link to a specific heading</Link>
        </li>
        <li>
          <Link to="/features/preview-a-web-link">Preview a web link</Link>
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

export function FindAndRepairBrokenLinksPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="findAndRepairBrokenLinks" />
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
          <h1>Find and repair broken links</h1>
          <p>
            Find out why a link in a desktop note does not open, point it at the intended note, and
            confirm it takes you there.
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
