import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import {
  LocalNoteIllustration,
  SyncedNoteIllustration
} from '@/v2/pages/guides/EncryptionIllustrations'

const sections = [
  {
    id: 'the-note-on-your-computer',
    title: 'The note on your computer',
    content: (
      <>
        <p>
          Maya writes a note called <strong>Pilot letters</strong> for the Harbor Beta counter test.
          It says, “Bring two paper bags and a phone on Monday.” MemryNote saves the note as a
          regular Markdown file in her desktop vault. A text editor that can open the file can read
          the same line. No sync plan is needed.
        </p>
        <LocalNoteIllustration />
        <p>
          To find an ordinary note file, open the note’s <strong>More actions</strong> menu. Choose{' '}
          <strong>Reveal in Finder</strong> on macOS, <strong>Show in Explorer</strong> on Windows,
          or <strong>Show in file manager</strong> on Linux.
        </p>
      </>
    )
  },
  {
    id: 'the-copy-used-for-sync',
    title: 'The copy used for sync',
    content: (
      <>
        <p>
          With a paid plan and sync enabled for Maya’s vault, MemryNote encrypts the note content on
          her desktop before sending it. The sync server stores encrypted content and the metadata
          it needs to operate sync, such as item types and update timestamps. It cannot read the
          note. Maya’s linked laptop decrypts the content locally.
        </p>
        <SyncedNoteIllustration />
        <p>
          Sync encryption does not encrypt the ordinary Markdown files on either computer or cover
          copies you export, email, or back up separately. Other app data can follow different
          rules. For example, MemryNote also encrypts Agent chat on disk.
        </p>
      </>
    )
  },
  {
    id: 'protect-the-desktop-copy',
    title: 'Protect the desktop copy',
    content: (
      <ul className="list-disc space-y-2 ps-5">
        <li>
          Use your operating system’s disk encryption to protect files at rest, such as FileVault on
          macOS, BitLocker on Windows, or LUKS on Linux where supported.
        </li>
        <li>Check how any separate backup or export is stored and who can read it.</li>
        <li>
          If you use sync, keep your recovery phrase somewhere private and safe. Do not share it or
          include it in a screenshot.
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
          <a href={`${DOCS_URL}/user-guide/sync/how-sync-works#end-to-end-encryption`}>
            How Sync Works
          </a>
        </li>
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
        </li>
        <li>
          <Link to="/security">Security at MemryNote</Link>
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

export function UnderstandWhatEncryptionProtectsPage() {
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
      <PageHead page="understandWhatEncryptionProtects" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/security">Security</Link>
          </nav>
          <h1>Understand what encryption protects</h1>
          <p>
            End-to-end encryption protects the note content you sync. Your desktop vault still holds
            ordinary Markdown files that you can open and read.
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
