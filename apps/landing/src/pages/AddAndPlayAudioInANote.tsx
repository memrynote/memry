import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/add-and-play-audio-in-a-note'

const sections = [
  { id: 'prepare-the-recording', title: 'Put the recording in your vault' },
  { id: 'embed-the-audio', title: 'Embed the audio below the decision' },
  { id: 'play-it-in-the-note', title: 'Play it in the note' },
  { id: 'related-guides', title: 'Related guides' }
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

export function AddAndPlayAudioInANotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="addAndPlayAudioInANote" />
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
          <h1>Add and play audio in a note</h1>
          <p>
            Put a recording next to the decision it belongs to, then listen without leaving the
            note. Start with an editable note in the desktop app and an audio file in the same
            vault.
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
          <section id="prepare-the-recording">
            <h2>Put the recording in your vault</h2>
            <ol>
              <li>
                Find the recording in your vault’s sidebar. In this example,{' '}
                <strong>Stock sample</strong> is an audio file in <strong>Studio North</strong>.
              </li>
              <li>
                Open the note where you want to listen. In <strong>Winter issue</strong>, Maya keeps
                the stock sample next to Lea’s decision to keep the red layout, so the reference is
                easy to find before the paper proof.
              </li>
            </ol>
            <p>
              This guide starts with audio already in the vault. A file that’s only in Downloads
              won’t appear in the note’s search results.
            </p>
          </section>
          <section id="embed-the-audio">
            <h2>Embed the audio below the decision</h2>
            <ol start={3}>
              <li>
                On an empty line below the decision, type <kbd>[[</kbd> and start typing the
                recording’s title, such as <strong>Stock sample</strong>.
              </li>
              <li>
                Click <strong>Embed</strong> beside the audio result. An audio player appears on
                that line.
              </li>
            </ol>
            <p>
              Choose <strong>Wiki link</strong> if you only want a reference that opens the file.{' '}
              <strong>Embed</strong> adds a player that uses the original recording instead of
              making a second copy. Keep that file in the vault so the player can find it.
            </p>
            <a href={`${media}/embed.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/embed.webp`}
                width="678"
                height="582"
                alt="In Winter issue, the Stock sample search result offers Embed for an inline player and Wiki link for a file reference."
              />
            </a>
          </section>
          <section id="play-it-in-the-note">
            <h2>Play it in the note</h2>
            <ol start={5}>
              <li>
                Press <strong>Play</strong> on the block. The control changes to{' '}
                <strong>Pause</strong> and the note stays open.
              </li>
              <li>
                Press <strong>Pause</strong> to stop at a detail. Close and reopen the note to check
                that the player is still in place.
              </li>
            </ol>
            <p>
              The player belongs to the note body, so you can keep reading the proof checklist while
              listening. If a file opens in its own tab instead, return to the note and choose{' '}
              <strong>Embed</strong> rather than <strong>Wiki link</strong>.
            </p>
            <a href={`${media}/playback.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/playback.webp`}
                width="678"
                height="582"
                alt="Winter issue shows a Pause button between Lea’s red-layout decision and the paper-proof checklist."
              />
            </a>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <a href={`${DOCS_URL}/user-guide/notes/wiki-links#creating-a-link`}>
                  Link two notes
                </a>
              </li>
              <li>
                <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/notes/attachments#audio-attachments`}>
                  Audio attachments
                </a>
              </li>
            </ul>
          </section>
        </div>
      </article>
      <V2Footer />
    </div>
  )
}
