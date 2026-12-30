import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { AppleNotesImportIllustration } from '@/v2/pages/guides/AppleNotesImportIllustration'

const sections = [
  {
    id: 'prepare-the-local-folder',
    title: 'Find the local Notes folder',
    content: (
      <div className="space-y-4">
        <p>
          You need MemryNote desktop on a Mac and a readable local Apple Notes library. In Finder,
          choose <strong>Go → Go to Folder</strong> and enter the usual library path:
        </p>
        <p>
          <code className="wrap-anywhere">~/Library/Group Containers/group.com.apple.notes</code>
        </p>
        <p>
          In the importer, choose the folder that directly contains <code>NoteStore.sqlite</code>,
          not the file itself or the parent <strong>Group Containers</strong> folder.
        </p>
        <p>
          To import from a backup, use a complete local copy of <code>group.com.apple.notes</code>.
          If you make the copy yourself, quit Apple Notes first and copy only when the library isn’t
          being updated. Keep <code>NoteStore.sqlite-wal</code> and{' '}
          <code>NoteStore.sqlite-shm</code> beside the database if present. Keep the rest of the
          folder structure too, including <code>Media/</code> and <code>Accounts/</code> if present.
          Leave the original in place. Keep the backup private, outside your vault and any
          cloud-synced folder.
        </p>
        <p>
          MemryNote reads a temporary, read-only database copy and looks for attachments in the
          folder you select. It doesn’t change your original library, sign in to iCloud, or download
          missing notes or attachments. If you see an iCloud account name, it comes from the local
          library.
        </p>
      </div>
    )
  },
  {
    id: 'select-folders',
    title: 'Choose what to import',
    content: (
      <>
        <ol>
          <li>
            Open the vault you want to import into. Go to <strong>Settings → Import</strong>. Under{' '}
            <strong>Note apps</strong>, select <strong>Apple Notes</strong>.
          </li>
          <li>
            Click <strong>Select Apple Notes folder…</strong> and choose the local library folder or
            its complete copy.
          </li>
          <li>
            The folder list starts with everything selected. Click <strong>Clear selection</strong>{' '}
            to start over, then select the folders you want. Selecting a parent also selects its
            subfolders. Select <strong>Notes without a folder</strong> separately if it appears and
            you want those notes. Maya selects <strong>Receipts</strong> under{' '}
            <strong>Harbor</strong> and leaves <strong>Lisbon</strong> unselected.
          </li>
          <li>
            If the list fails to load, use <strong>Close</strong> at the top of the dialog. Starting
            the import can bring over the whole library. Check that the source folder is readable
            and its database and any companion files are together. Once the selection is correct,
            click <strong>Start import</strong>.
          </li>
        </ol>
        <AppleNotesImportIllustration frame="selection" />
      </>
    )
  },
  {
    id: 'check-the-import',
    title: 'Check the imported note',
    content: (
      <>
        <ol>
          <li>
            Review <strong>Import complete</strong> for any skipped or failed items, then click{' '}
            <strong>Done</strong>.
          </li>
          <li>
            In <strong>Collections</strong>, expand <strong>Apple Notes</strong> and open the folder
            you imported. In this single-account example, the path is{' '}
            <strong>Apple Notes → Harbor → Receipts</strong>. If the library has multiple accounts,
            look for the account name directly under <strong>Apple Notes</strong> first.
          </li>
          <li>
            Open <strong>Oak Bakery counter proof</strong> and check the table and the bold pickup
            time. If you imported notes with attachments, open the ones you need before relying on
            the new copies.
          </li>
        </ol>
        <AppleNotesImportIllustration frame="note" />
      </>
    )
  },
  {
    id: 'import-limits',
    title: 'What stays behind',
    content: (
      <p>
        This is a one-time import, not sync. Running it again can create duplicates. Scans and
        drawings aren’t converted. Locked notes can be skipped, and attachments inside locked notes
        aren’t imported.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
        </li>
        <li>
          <Link to="/features/organize-notes-in-nested-folders">
            Organize notes in nested folders
          </Link>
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

export function ImportFromAppleNotesPage() {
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
      <PageHead page="importFromAppleNotes" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Apple Notes</h1>
          <p>Bring selected Apple Notes folders into your MemryNote vault on macOS.</p>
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
