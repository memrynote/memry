import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/lock-a-note-against-edits'

const sections = [
  { id: 'lock-the-note', title: 'Lock the note' },
  { id: 'check-the-lock', title: 'Check what the lock changes' },
  { id: 'unlock-the-note', title: 'Unlock the note to make a change' },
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

export function LockANoteAgainstEditsPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="lockANoteAgainstEdits" />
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
          <h1>Lock a note against edits</h1>
          <p>
            Make a note read-only in the MemryNote desktop app so you can refer to it without
            changing it by mistake. Start with an editable note in your open vault.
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
          <section id="lock-the-note">
            <h2>Lock the note</h2>
            <p>
              For Tide Books, Maya uses brass aisle numbers on the bookmark map because the shelf
              names change. She locks <strong>Bookshop brief</strong> to keep the route and the
              print size in one reference during the paper proof.
            </p>
            <ol>
              <li>Open the note you want to lock.</li>
              <li>
                Click <strong>More actions (⋯)</strong> at the top right of the note.
              </li>
              <li>
                Choose <strong>Lock note</strong>. Look for{' '}
                <strong>Locked. Read-only for you and for agents.</strong> above the editor.
              </li>
            </ol>
            <a href={`${media}/lock-menu.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/lock-menu.webp`}
                width="1240"
                height="775"
                alt="The More actions menu in Bookshop brief shows Lock note after a search for lock."
              />
            </a>
            <p>
              You can also right-click the note in the sidebar and choose <strong>Lock note</strong>{' '}
              there.
            </p>
          </section>
          <section id="check-the-lock">
            <h2>Check what the lock changes</h2>
            <p>
              Open the note again to check for the lock notice. You can still read the route in{' '}
              <strong>Bookshop brief</strong>, but you can no longer change the text, title, tags,
              or properties while the note is locked.
            </p>
            <a href={`${media}/locked-note.webp`} className="block cursor-zoom-in">
              <img
                src={`${media}/locked-note.webp`}
                width="820"
                height="625"
                alt="The Locked. Read-only for you and for agents. notice appears above Bookshop brief, with the print instructions still visible."
              />
            </a>
            <p>
              The lock controls edits in MemryNote. It does not add a password, encrypt the note, or
              change who can open it. A device that has not received the lock yet or does not
              support locks can still send edits through sync.
            </p>
            <p>
              MemryNote also marks the note’s file read-only on disk. That is not a guarantee
              against changes made outside the app.
            </p>
          </section>
          <section id="unlock-the-note">
            <h2>Unlock the note to make a change</h2>
            <ol start={4}>
              <li>
                Open <strong>More actions (⋯)</strong> again and choose <strong>Unlock note</strong>
                . The lock notice disappears and the editor accepts changes again.
              </li>
              <li>
                Make the correction. If you still need the note as a fixed reference, choose{' '}
                <strong>Lock note</strong> again.
              </li>
            </ol>
            <p>
              If the note is read-only because its folder is locked, unlock that folder instead.
              Removing a lock on the note itself does not override the folder lock.
            </p>
          </section>
          <section id="related-guides">
            <h2>Related guides</h2>
            <ul className="space-y-2">
              <li>
                <Link to="/features/create-a-note">Create a note</Link>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/notes/read-only-locks`}>
                  Folder locks and edits from outside MemryNote
                </a>
              </li>
              <li>
                <a href={`${DOCS_URL}/user-guide/notes/version-history`}>
                  Find an earlier version of a note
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
