import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'before-you-start',
    title: 'Find the vault with the history',
    content: (
      <>
        <p>
          Use MemryNote on macOS, Windows or Linux. Open the same local vault where the earlier
          version was saved. Version history works offline and does not sync. If you edited on
          another computer, check that computer even if the note itself appears here.
        </p>
        <p>
          If the note is read-only, choose <strong>Unlock note</strong> first. If it inherits a
          folder lock, right-click that folder in the sidebar and choose{' '}
          <strong>Unlock folder</strong>.
        </p>
      </>
    )
  },
  {
    id: 'preview-a-version',
    title: 'Preview the earlier text',
    content: (
      <>
        <ol>
          <li>
            Open the note. In its top-right <strong>More actions (⋯)</strong> menu, choose{' '}
            <strong>Version history</strong>.
          </li>
          <li>
            Select a version, then click <strong>Show Preview</strong> if the preview is hidden. The
            list shows the newest saved version first, with its age and word count. The read-only
            preview shows the exact date, time and text. Nothing changes in the open note yet.
          </li>
        </ol>
        <a
          href="/guides/restore-an-earlier-version-of-a-note/version-menu.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/restore-an-earlier-version-of-a-note/version-menu.webp"
            width="1100"
            height="690"
            alt="The More actions menu on Winter issue shows Version history. The shortened note is visible beside it."
          />
        </a>
        <p>
          In <strong>Winter issue</strong>, Maya shortened the brief before sending Lea the folded
          proof. In the earlier version, she looks for the instruction to extend the red by 3 mm and
          the reminder to scan the code on paper.
        </p>
        <a
          href="/guides/restore-an-earlier-version-of-a-note/version-preview.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/restore-an-earlier-version-of-a-note/version-preview.webp"
            width="674"
            height="650"
            alt="The saved Winter issue version previews the 3 mm bleed and paper scan instructions, with Restore above the preview."
          />
        </a>
      </>
    )
  },
  {
    id: 'restore-the-version',
    title: 'Restore the note and check the result',
    content: (
      <>
        <ol start={3}>
          <li>
            Click <strong>Restore</strong> in the preview. In <strong>Restore this version?</strong>
            , click <strong>Restore</strong> again.
          </li>
          <li>
            The history closes and the open note shows the restored body. In{' '}
            <strong>Winter issue</strong>, the print checklist is back. The note’s current title,
            properties and note-level tags stay as they are.
          </li>
        </ol>
        <a
          href="/guides/restore-an-earlier-version-of-a-note/restored-note.webp"
          className="block cursor-zoom-in"
        >
          <img
            src="/guides/restore-an-earlier-version-of-a-note/restored-note.webp"
            width="718"
            height="735"
            alt="Winter issue shows the restored print checklist and retains the paper-proof tag and four current properties."
          />
        </a>
        <p>
          Restoring replaces the whole body, not just the missing passage. To reverse a restore,
          reopen <strong>Version history</strong> and restore the version MemryNote saved of the
          text it just replaced. Look for it at the top of the list.
        </p>
      </>
    )
  },
  {
    id: 'missing-version',
    title: 'If the version is missing',
    content: (
      <div className="guide-example">
        <p>
          History does not record every keystroke. MemryNote can save the prior text when the body’s
          word count changes by at least 10 between saves, or keep the current text when you quit
          with the note open. Older versions can be pruned.
        </p>
        <p>
          If the version is gone, look for a backup that already contains the text you need. A
          Markdown-only backup can give you the text of the note as it was at backup time, not its
          version history. Open that copy separately and copy back only what you need.
        </p>
        <p>
          To back up version history itself, quit MemryNote and back up the whole vault, including
          the hidden <code>.memry</code> folder. The backup must contain the version you want. Check
          a separate copy of that backup with sync off rather than replacing your working vault. A
          freshly synced vault will not bring that history back.
        </p>
      </div>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/version-history`}>When note versions are saved</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/notes/read-only-locks`}>
            Lock or unlock a note or folder
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/guide/first-run#what-gets-created`}>Find the files in your vault</a>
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

export function RestoreAnEarlierVersionOfANotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="restoreAnEarlierVersionOfANote" />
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
          <h1>Restore an earlier version of a note</h1>
          <p>
            Find the text you lost, preview it, and bring it back into the open note on desktop.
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
