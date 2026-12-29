import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/add-comments-to-a-note'

const sections = [
  {
    id: 'choose-the-text',
    title: 'Choose the text to comment on',
    content: (
      <>
        <ol>
          <li>
            Open an editable note in the desktop app. In <strong>Night Bus brief</strong>, Maya
            needs to check how the low end sounds on earbuds before she sends June the mix and
            instrumental.
          </li>
          <li>
            Select the words you want to refer to. In this note, select{' '}
            <strong>Check the low end</strong>. Keep the selection inside one block.
          </li>
          <li>
            Click <strong>Comment</strong> (the speech bubble) in the formatting toolbar. Selecting
            text opens the toolbar, but the comment box opens only when you click{' '}
            <strong>Comment</strong>.
          </li>
        </ol>
        <figure>
          <a href={`${media}/select.webp`} className="block cursor-zoom-in">
            <picture>
              <source
                media="(max-width: 600px)"
                srcSet={`${media}/select-mobile.webp`}
                width="480"
                height="272"
              />
              <img
                src={`${media}/select.webp`}
                width="764"
                height="548"
                alt="Night Bus brief with Check the low end selected and Comment visible in the formatting toolbar."
              />
            </picture>
          </a>
          <figcaption className="mt-2 text-sm">
            Cover photo:{' '}
            <a href="https://commons.wikimedia.org/wiki/File:Empty_seats_on_bus.jpg">
              Empty seats on bus
            </a>{' '}
            by lurkingherern, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>,
            cropped.
          </figcaption>
        </figure>
        <p>
          Pick enough words to identify the passage later. A short, specific selection is easier to
          find again than a whole paragraph. If <strong>Comment</strong> is unavailable, check that
          the selection doesn’t cross into another block. For two separate passages, add one comment
          to each so you can clear either question without losing the other.
        </p>
      </>
    )
  },
  {
    id: 'send-the-comment',
    title: 'Write and send the comment',
    content: (
      <>
        <ol start={4}>
          <li>
            In the comment box, write the check you want to make. For this mix, type{' '}
            <strong>On earbuds, does the kick cover the first word after the pause?</strong>
          </li>
          <li>
            Click the up-arrow button, <strong>Send comment</strong>. Look for the marked words and
            the review card beside them. The original wording stays in the note.
          </li>
        </ol>
        <a href={`${media}/compose.webp`} className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet={`${media}/compose-mobile.webp`}
              width="327"
              height="135"
            />
            <img
              src={`${media}/compose.webp`}
              width="1015"
              height="517"
              alt="The comment box beside the low-end check holds the question about the kick, with the Send comment arrow visible."
            />
          </picture>
        </a>
        <p>
          Use a comment for the question and the note body for the decision. Here, the question
          specifies what to listen for, but the brief still tells Maya to check the low end before
          sending the files.
        </p>
        <p>
          Need to add a reference? Use the paperclip to attach a file alongside your text. Wait for
          the attachment to finish before sending, and leave a line that says what to look for. If
          you attach an image, the saved card shows a thumbnail you can click to inspect it.
        </p>
        <p>
          To emphasize a phrase in the comment, select it in the comment box and use the formatting
          toolbar there, not the one in the note body. For example, bold <strong>On earbuds</strong>{' '}
          to make the listening condition easy to spot.
        </p>
      </>
    )
  },
  {
    id: 'return-to-the-comment',
    title: 'Return to the comment later',
    content: (
      <>
        <p>
          Close and reopen the note. Find the same passage and its card on the right. If the editor
          is narrow and shows a numbered speech bubble instead, click it to open the card. The
          bubble is next to the passage, so you can open the comment there without selecting the
          words again.
        </p>
        <a href={`${media}/reopened.webp`} className="block cursor-zoom-in">
          <picture>
            <source
              media="(max-width: 600px)"
              srcSet={`${media}/reopened-mobile.webp`}
              width="411"
              height="153"
            />
            <img
              src={`${media}/reopened.webp`}
              width="1015"
              height="517"
              alt="The saved earbud-check comment sits beside Check the low end, with a checkmark for Resolve."
            />
          </picture>
        </a>
        <p>
          After checking the mix on earbuds, choose <strong>Resolve</strong> (the checkmark) on the
          card. The card and its mark go away. <strong>Check the low end</strong> stays in the
          brief. If the question still needs work, choose <strong>Edit comment</strong> instead. Use{' '}
          <strong>Delete comment</strong> for a comment you added by mistake.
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
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
        <li>
          <Link to="/features/format-text-with-markdown-shortcuts">
            Format text with Markdown shortcuts
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/editing#comments`}>
            Format or attach files to comments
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
  const readingLine = Math.max(96, window.innerHeight * 0.25)
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section || section.getBoundingClientRect().top > readingLine) break
    current = id
  }
  return current
}

export function AddCommentsToNotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="addCommentsToNote" />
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
          <h1>Add comments to a note</h1>
          <p>
            Attach a question or a follow-up to specific words in a desktop note. The comment
            appears beside the passage without changing what the note says.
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
