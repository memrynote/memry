import '@/v2/v2.css'
import '@/v2/pages/guides/offline-notes-illustration.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { Cloud, CloudOff, Laptop, Monitor, TramFront } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const oldLine = 'Walk down on the shady side.'
const newLine = 'Walk down the shady side past the blue-tile counter.'

function OfflineScene({ phase }: { phase: 'offline' | 'delivered' }) {
  const offline = phase === 'offline'
  const MainDevice = offline ? Laptop : Monitor
  const OtherDevice = offline ? Monitor : Laptop
  const StatusIcon = offline ? CloudOff : Cloud

  return (
    <figure className="offline-scene">
      <figcaption>
        <span>Illustration · synthetic data</span>
        <strong>{offline ? 'Offline: saved on the laptop' : 'After both computers sync'}</strong>
        {offline
          ? 'The laptop has the edit. The studio desktop still has the old wording.'
          : 'The studio desktop shows the new wording after receiving the edit.'}
      </figcaption>
      <div className="offline-scene-devices">
        <div className="offline-scene-window">
          <div className="offline-scene-device">
            <MainDevice aria-hidden="true" /> {offline ? 'Travel laptop' : 'Studio desktop'}
          </div>
          <div className="offline-scene-note">
            <p className="offline-scene-context">Maya / Lisbon</p>
            <p className="offline-scene-title">
              <TramFront aria-hidden="true" /> Lisbon by tram
            </p>
            <p>Ride up to Graça before the queues form.</p>
            <p className="offline-scene-edit">{newLine}</p>
          </div>
          <div className="offline-scene-status">
            <StatusIcon aria-hidden="true" />
            <div>
              <strong>{offline ? 'Offline (1 change pending)' : 'Synced'}</strong>
              {offline && <p>Will sync when back online</p>}
            </div>
          </div>
        </div>
        <div className="offline-scene-window">
          <div className="offline-scene-device">
            <OtherDevice aria-hidden="true" /> {offline ? 'Studio desktop' : 'Travel laptop'}
          </div>
          <div className="offline-scene-note">
            <p className="offline-scene-context">Lisbon by tram</p>
            <p>{offline ? oldLine : newLine}</p>
          </div>
        </div>
      </div>
    </figure>
  )
}

const sections = [
  {
    id: 'before-you-go-offline',
    title: 'Before you go offline',
    content: (
      <ul className="list-disc space-y-3 ps-6">
        <li>
          <strong>To edit on this computer:</strong> Open the desktop vault and make sure the note
          is already available there. You don’t need an account or a plan to edit a local note.
        </li>
        <li>
          <strong>To get the edit on another computer:</strong> You need an active paid sync plan,
          both computers already linked, and the same vault set up for sync on both. Open the
          existing note on both computers before taking the first one offline.
        </li>
      </ul>
    )
  },
  {
    id: 'edit-and-confirm-the-local-copy',
    title: 'Edit and confirm the local copy',
    content: (
      <>
        <ol>
          <li>
            While offline, open the note and edit its body. In <strong>Lisbon by tram</strong>, Maya
            replaces “{oldLine}” with “{newLine}”
          </li>
          <li>
            Close and reopen the note on that computer. Look for the new wording. Saved edits and
            queued note changes survive quitting, so you can still read the edit after reopening
            MemryNote while offline.
          </li>
          <li>
            If the vault syncs, click the cloud in the sidebar footer for details. A queued change
            can show <strong>Offline (1 change pending)</strong> and{' '}
            <strong>Will sync when back online</strong>. The other computer won’t see the edit yet.
          </li>
        </ol>
        <OfflineScene phase="offline" />
      </>
    )
  },
  {
    id: 'reconnect-and-check-the-other-copy',
    title: 'Reconnect and check the other copy',
    content: (
      <>
        <ol start={4}>
          <li>
            Reconnect the first computer and leave MemryNote open. With sync enabled and not paused,
            queued changes can go out when the app reaches the sync service again.
          </li>
          <li>
            If you paused sync yourself, reconnecting won’t clear <strong>Paused</strong>. Click the
            cloud and choose <strong>Resume</strong>, or choose <strong>Sync Now</strong> to end the
            pause and start a sync immediately.
          </li>
          <li>
            On the second online computer, open the same vault and the same note after it has had a
            chance to sync. Look for “{newLine}” The line itself confirms delivery;{' '}
            <strong>Synced</strong> on the first computer alone doesn’t.
          </li>
        </ol>
        <OfflineScene phase="delivered" />
        <p className="mt-5">
          If the vault shows <strong>Local only</strong>, reconnecting won’t send the edit. If the
          vault normally syncs and the edit is still missing, check the cloud menu on both computers
          for an offline or paused state, or a prompt to sign in, before trying{' '}
          <strong>Sync Now</strong>.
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
          <a href={`${DOCS_URL}/user-guide/sync/linking-devices`}>Link another device</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/sync/how-sync-works#pause-resume`}>
            How sync works: pause and resume
          </a>
        </li>
        <li>
          <Link to="/features/restore-an-earlier-version-of-a-note">Restore a note version</Link>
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

export function EditNotesOfflineAndSyncLaterPage() {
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
      <PageHead page="editNotesOfflineAndSyncLater" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Edit notes offline and sync later</h1>
          <p>
            Edit an existing note in MemryNote on desktop without a connection. The edit saves on
            that computer. If your vault is set up to sync, check the other copy after reconnecting.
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
