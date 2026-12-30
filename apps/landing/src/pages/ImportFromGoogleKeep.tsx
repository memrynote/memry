import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Check, FileText, Folder } from 'lucide-react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const illustrationFrame =
  'overflow-hidden rounded-xl border border-[var(--v2-tile)] text-sm text-[var(--v2-ink)]'
const illustrationHeader =
  'border-b border-[var(--v2-tile)] bg-[var(--v2-sheet)] px-4 py-2 font-semibold'

function KeepSourceIllustration() {
  return (
    <figure className="keep-import-illustration my-6">
      <div aria-hidden="true" className={illustrationFrame}>
        <div className={illustrationHeader}>Settings → Import</div>
        <div className="bg-[var(--v2-paper-sunk)] p-3 sm:p-5">
          <div className="mx-auto max-w-md rounded-lg border border-[var(--v2-tile)] bg-[var(--v2-sheet)]">
            <div className="grid gap-3 p-4">
              <div>
                <div className="text-base font-semibold">Import from Google Keep</div>
                <div className="mt-1">Import a Google Takeout Keep export (.json or .zip)</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md border border-[var(--v2-tile)] px-2.5 py-1.5 font-medium">
                  Choose file…
                </span>
                <span>1 file selected</span>
              </div>
            </div>
            <div className="flex justify-end border-t border-[var(--v2-tile)] px-4 py-2.5">
              <span className="rounded-md bg-[#ff671a] px-2.5 py-1.5 font-semibold text-[#23150e]">
                Start import
              </span>
            </div>
          </div>
        </div>
      </div>
      <figcaption className="mt-2 text-sm">
        <strong>Illustration · synthetic data.</strong> In Settings → Import, the Google Keep dialog
        shows one selected file, <code>lisbon-keep.zip</code>, and <strong>Start import</strong> is
        ready.
      </figcaption>
    </figure>
  )
}

function KeepNoteIllustration() {
  return (
    <figure className="keep-import-illustration my-6">
      <div aria-hidden="true" className={illustrationFrame}>
        <div className={illustrationHeader}>Collections</div>
        <div className="grid bg-[var(--v2-sheet)] sm:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
          <div className="hidden border-e border-[var(--v2-tile)] bg-[var(--v2-paper-sunk)] p-3 sm:block">
            <div className="flex items-center gap-2 px-2 py-1.5 font-medium">
              <Folder className="size-4 shrink-0" />
              Google Keep
            </div>
            <div className="ms-2 flex items-start gap-2 rounded-md bg-[var(--v2-tile)] px-2 py-1.5">
              <FileText className="mt-0.5 size-4 shrink-0" />
              Alfama route check
            </div>
          </div>
          <div className="min-w-0 space-y-3 p-4 sm:p-5">
            <div className="text-xs">Google Keep</div>
            <div className="text-xl font-semibold tracking-tight sm:text-2xl">
              Alfama route check
            </div>
            <div className="inline-block rounded-md bg-[var(--v2-tile)] px-2 py-1 text-xs font-semibold">
              Keep/Label/Lisbon
            </div>
            <div className="grid gap-2">
              <div className="flex items-center gap-2">
                <span className="grid size-4 shrink-0 place-items-center rounded bg-[#ff671a] text-[#23150e]">
                  <Check className="size-3.5" />
                </span>
                Walk the hill approach
              </div>
              <div className="flex items-center gap-2">
                <span className="size-4 shrink-0 rounded border border-current" />
                Confirm the 09:30 entry
              </div>
            </div>
            <div className="max-w-80 rounded-md bg-[var(--v2-paper-sunk)] p-2.5">
              <svg viewBox="0 0 352 66" className="block w-full" fill="none" stroke="currentColor">
                <path d="M20 33h48l23-19h79l38 38h55l25-19h44" strokeWidth="2" opacity=".35" />
                <path
                  d="M68 33h65l19 19h56l30-38h50"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="68" cy="33" r="5" fill="currentColor" />
                <circle cx="288" cy="14" r="5" fill="currentColor" />
              </svg>
              <div className="mt-1 text-xs">Alfama hill route</div>
            </div>
          </div>
        </div>
      </div>
      <figcaption className="mt-2 text-sm">
        <strong>Illustration · synthetic data.</strong> In the Google Keep folder, Alfama route
        check shows the Lisbon tag, the hill approach checked off, the entry time still open, and
        the route image inline.
      </figcaption>
    </figure>
  )
}

const sections = [
  {
    id: 'get-a-keep-export',
    title: 'Get a Keep export',
    content: (
      <p>
        Use MemryNote on desktop and a local Google Takeout export that includes Keep. Keep the{' '}
        <code>.zip</code> intact to bring along its attachments. To import individual notes instead,
        select their Keep <code>.json</code> files and leave any referenced media at its original
        relative path beside the JSON or in its subfolders. You don’t sign in to Google from
        MemryNote.
      </p>
    )
  },
  {
    id: 'import-the-export',
    title: 'Import the export',
    content: (
      <>
        <ol>
          <li>
            Open the destination vault. Go to <strong>Settings → Import</strong> and click{' '}
            <strong>Import</strong> next to <strong>Google Keep</strong>.
          </li>
          <li>
            Click <strong>Choose file…</strong> and select the local Takeout <code>.zip</code> or
            one or more Keep <code>.json</code> files. In this example, Maya picks{' '}
            <code>lisbon-keep.zip</code>. Select the ZIP or its extracted JSON files for the same
            notes, not both.
          </li>
          <li>
            Click <strong>Start import</strong>. In <strong>Import complete</strong>, review the
            imported item and attachment counts, plus any skipped items. Then click{' '}
            <strong>Done</strong>.
          </li>
        </ol>
        <KeepSourceIllustration />
      </>
    )
  },
  {
    id: 'check-the-imported-note',
    title: 'Check the imported note',
    content: (
      <>
        <p>
          In <strong>Collections</strong>, open the <strong>Google Keep</strong> folder, then open{' '}
          <strong>Alfama route check</strong>. Look for <code>Keep/Label/Lisbon</code> and check
          that the hill approach is still checked, the entry time is still open, and the route image
          appears in the note. Other supported file types appear as clickable attachments. If an
          attachment is missing, check the import summary and confirm the file was in the ZIP or
          still sits at the path referenced by the JSON.
        </p>
        <KeepNoteIllustration />
        <p>
          Checklist items stay in the note. MemryNote creates linked tasks from them, keeping
          checked items completed and unchecked items open. If a task can’t be created, its line
          stays a checkbox.
        </p>
      </>
    )
  },
  {
    id: 'what-does-not-import',
    title: 'What does not import',
    content: (
      <p>
        MemryNote skips HTML and TXT copies in the Takeout ZIP. It doesn’t import reminder dates or
        collaborator information. This is a one-time copy, not sync: importing the same files again
        can create duplicates.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/organize-notes-with-tags">Organize notes with tags</Link>
        </li>
        <li>
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/import#importing-from-google-keep`}>
            Google Keep import reference
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/import#checklists-become-tasks`}>
            How imported checklists become tasks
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
  if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1) {
    return sections[sections.length - 1].id
  }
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

export function ImportFromGoogleKeepPage() {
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
      <PageHead page="importFromGoogleKeep" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Google Keep</h1>
          <p>
            Bring a local Keep export into MemryNote on desktop, then check the imported notes,
            checklists, and attachments.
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
