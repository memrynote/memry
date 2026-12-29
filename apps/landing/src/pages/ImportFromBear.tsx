import '@/v2/v2.css'
import './import-from-bear.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const sections = [
  {
    id: 'prepare-your-export',
    title: 'Prepare your export',
    content: (
      <p>
        In Bear, choose <strong>File → Export Notes → Bear Notes (.bear2bk)</strong>. Keep the
        archive intact and open the vault you want to import into in MemryNote on desktop. The
        picker also lists <code>.zip</code>, but the importer looks for Bear TextBundles inside the
        archive, not ordinary Markdown files. It does not take loose <code>.textbundle</code>{' '}
        folders.
      </p>
    )
  },
  {
    id: 'import-the-archive',
    title: 'Import the archive',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Settings → Import</strong> and select <strong>Bear</strong> under{' '}
            <strong>Note apps</strong>.
          </li>
          <li>
            Select <strong>Choose file…</strong> and pick your <code>.bear2bk</code> archive.
          </li>
          <li>
            Select <strong>Start import</strong>. In <strong>Import complete</strong>, review the
            notes and attachments counted and any skipped or failed items. Select{' '}
            <strong>Done</strong>.
          </li>
        </ol>
        <figure className="bear-guide-figure">
          <div className="bear-guide-scene">
            <div className="bear-guide-bar">Settings › Import › Note apps › Bear</div>
            <div className="bear-guide-dialog">
              <strong>Import from Bear</strong>
              <p>Import a Bear .bear2bk archive (notes, tags, attachments)</p>
              <div className="bear-guide-controls">
                <span>Choose file…</span>
                <span>1 file selected</span>
                <span>Start import</span>
              </div>
            </div>
            <dl className="bear-guide-export">
              <dt>Winter Issue.bear2bk</dt>
              <dd>
                Winter issue <span>Active · red-proof.png</span>
              </dd>
              <dd>
                Paper decision <span>Archived</span>
              </dd>
              <dd>
                Blue rough <span>Trashed</span>
              </dd>
            </dl>
          </div>
          <figcaption>
            Illustration · Synthetic data. The selected archive contains three notes.
          </figcaption>
        </figure>
      </>
    )
  },
  {
    id: 'check-the-notes',
    title: 'Check the notes',
    content: (
      <>
        <p>
          Open <strong>Bear</strong> in your vault. Active notes go in <strong>Bear</strong>,
          archived notes in <strong>Bear / Archived</strong>, and trashed notes in{' '}
          <strong>Bear / Trash</strong>. Archived and Trash are import folders, not archive or trash
          actions in MemryNote. Valid creation and modification dates carry over.
        </p>
        <figure className="bear-guide-figure">
          <div className="bear-guide-scene">
            <div className="bear-guide-bar">Bear › Winter issue</div>
            <div className="bear-guide-workspace">
              <ul className="bear-guide-tree" aria-label="Folders and notes">
                <li>Bear</li>
                <li>↳ Winter issue</li>
                <li>↳ Archived / Paper decision</li>
                <li>↳ Trash / Blue rough</li>
              </ul>
              <div className="bear-guide-note">
                <strong>Winter issue</strong>
                <p className="bear-guide-tags">
                  <span>studio/print</span>
                  <span>paper_proof</span>
                </p>
                <p>Keep the red. Leave half the bench photo clear for type.</p>
                <p className="bear-guide-proof">
                  <strong>Red half-page proof</strong>
                  <br />
                  red-proof.png · copied attachment
                </p>
                <p>
                  Confirm stock in <code>[[Paper decision]]</code>.
                </p>
                <p>
                  Old stock list: original <code>bear://</code> URL retained.
                </p>
              </div>
            </div>
          </div>
          <figcaption>
            Illustration · Synthetic data. Maya checks that Lea’s red proof and the paper decision
            are still together.
          </figcaption>
        </figure>
        <p>
          In <strong>Winter issue</strong>, look for the <strong>studio/print</strong> and{' '}
          <strong>paper_proof</strong> tags. Bear’s <code>#[paper proof]#</code> becomes{' '}
          <code>paper_proof</code>. Open the red proof to check that the attachment was copied. The
          file must be in the export and referenced in the note. Repeating the same image reference
          in one note reuses the saved attachment.
        </p>
        <p>
          The link to <strong>Paper decision</strong> becomes <code>[[Paper decision]]</code>{' '}
          because its Bear note ID is in the export. A link to a missing note, such as{' '}
          <strong>Old stock list</strong>, keeps its original <code>bear://</code> URL.
        </p>
      </>
    )
  },
  {
    id: 'what-to-watch-for',
    title: 'What to watch for',
    content: (
      <ul className="list-disc space-y-2 ps-5">
        <li>
          Include link destinations in the same export. If you import them later, replace any
          remaining Bear URLs by hand.
        </li>
        <li>
          Attachments over 100 MiB can be skipped even when the note imports. Check the summary and
          keep your original export until you’ve checked the notes.
        </li>
        <li>Importing again adds notes rather than updating the first import.</li>
      </ul>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/link-two-notes">Link two notes</Link>
        </li>
        <li>
          <Link to="/features/attach-files-to-a-note">Attach files to a note</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/import#importing-from-bear`}>Importing notes</a>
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

export function ImportFromBearPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  useEffect(() => {
    const section = sections.find(({ id }) => window.location.hash === `#${id}`)
    const target = section && document.getElementById(section.id)
    const frame = target
      ? requestAnimationFrame(() => scrollToLandingTarget(target, { immediate: true }))
      : undefined
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [])

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="importFromBear" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
          </nav>
          <h1>Import from Bear</h1>
          <p>
            Move a Bear export into your MemryNote desktop vault, then check the notes, tags,
            attachments, and links.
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
            <section key={id} id={id} className="space-y-4">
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
