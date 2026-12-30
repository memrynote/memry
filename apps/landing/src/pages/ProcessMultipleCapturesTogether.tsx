import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/process-multiple-captures-together'

const sections = [
  {
    id: 'select-the-captures',
    title: 'Select the captures',
    content: (
      <>
        <ol>
          <li>
            Open your vault in the desktop app and choose <strong>Inbox</strong> in the sidebar.
            Stay in the active <strong>Inbox</strong> list and close any open item detail panel.
          </li>
          <li>
            Hover over each capture and click its checkbox. Click the checkbox, not the title. For
            Maya’s Winter Issue review, select <strong>Winter Issue · printer’s proof</strong> and{' '}
            <strong>Ask Lea for the uncoated stock</strong>. Leave the color study and Lisbon photo
            unchecked.
          </li>
          <li>
            Check the ticks and the <strong>2 selected</strong> count before you use the bar at the
            bottom. Click a checked box again to remove just that item from the batch.
          </li>
        </ol>
        <a href={`${mediaRoot}/selection.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/selection.webp`}
            width="730"
            height="412"
            alt="The printer’s proof and the stock memo are checked. The color study and Lisbon capture are unchecked, and the bottom bar shows 2 selected."
          />
        </a>
        <p>
          For a range, click the first checkbox, then hold <kbd>Shift</kbd> and click the last
          checkbox. This adds both ends and the rows between them to your selection. It does not
          clear any other checked rows.
        </p>
        <p>
          With the detail panel closed and no text field focused, use the arrow keys to move between
          rows and <kbd>X</kbd> to toggle the focused row. Press <kbd>⌘</kbd> + <kbd>A</kbd> on Mac
          or <kbd>Ctrl</kbd> + <kbd>A</kbd> on Windows and Linux to select every loaded row that
          matches the current filter and is in an expanded date group, including rows below the
          window. It does not select captures that have not loaded yet.
        </p>
        <p>
          Before changing filters or collapsing a date group, click <strong>Deselect all</strong> or
          press <kbd>Esc</kbd> with no menu or panel open. Hiding a checked row is not the same as
          unchecking it. Select again and recheck the count before acting. For <strong>File</strong>
          , <strong>Tag</strong>, or <strong>Archive</strong>, select no more than 100 items at a
          time.
        </p>
      </>
    )
  },
  {
    id: 'tag-without-moving',
    title: 'Tag without moving anything',
    content: (
      <>
        <ol start={4}>
          <li>
            Click <strong>Tag</strong> in the bottom bar. Enter <strong>winter-issue</strong> and
            choose it in the tag picker.
          </li>
          <li>
            Click <strong>Apply to 2 items</strong>. Both captures stay in the active Inbox, and the
            confirmation reports how many items got the tag. The unchecked photo stays untagged by
            this action.
          </li>
        </ol>
        <div className="guide-example">
          <img
            src={`${mediaRoot}/tag-pair.webp`}
            width="344"
            height="130"
            alt="The Tag popover shows the winter-issue tag above the Apply to 2 items button."
          />
        </div>
        <p>
          Use <strong>Tag</strong> when the captures still need review. If you only want to label
          them, stop here and clear the selection before you move on.
        </p>
      </>
    )
  },
  {
    id: 'snooze-or-archive',
    title: 'Snooze or archive a batch',
    content: (
      <ul>
        <li>
          <strong>Snooze</strong> when you want the selected captures back later. Pick one future
          time for the batch. The captures leave the active list until then. To check the scheduled
          time for each one, open <strong>Show snoozed items</strong> and look under{' '}
          <strong>Upcoming</strong>.
        </li>
        <li>
          <strong>Archive</strong> when you’re done with the captures. Check the number in the
          confirmation dialog before you confirm. The captures leave the active list but are not
          deleted. To bring one back, find it in <strong>Archived</strong> and choose{' '}
          <strong>Restore to inbox</strong>.
        </li>
      </ul>
    )
  },
  {
    id: 'file-to-one-folder',
    title: 'File to one folder',
    content: (
      <>
        <ol>
          <li>
            Select the captures that belong in the same folder. Click <strong>File</strong> in the
            bottom bar and check the <strong>Items to file</strong> list.
          </li>
          <li>
            Choose the folder and click <strong>File 2 items</strong> for a pair. Open the folder to
            check the results. Each successfully filed capture leaves the active Inbox and has its
            own result in the destination. The captures are not combined into one note.
          </li>
        </ol>
        <div className="guide-example">
          <img
            src={`${mediaRoot}/file-pair.webp`}
            width="420"
            height="510"
            alt="The File 2 Items panel lists the proof and the stock memo, with Studio North selected as the destination."
          />
        </div>
        <p>
          In Maya’s example, the PDF and the voice memo appear as separate files in{' '}
          <strong>Studio North</strong>.
        </p>
        <p>
          If the confirmation says only some items were filed, check which ones reached the folder
          before you retry. For different folders, file separate batches. To link a capture to an
          existing note or use <strong>Convert to</strong>, open that capture’s detail panel
          instead.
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
          <Link to="/features/process-an-inbox-item">Process an inbox item</Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/inbox/filters`}>Filter inbox items</a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/inbox/snooze-archive`}>
            Snooze, archive, or restore inbox items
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

export function ProcessMultipleCapturesTogetherPage() {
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
      <PageHead page="processMultipleCapturesTogether" />
      <a href="#guide" className="sr-only focus:not-sr-only">
        Skip to guide
      </a>
      <V2Nav theme={theme} onToggleTheme={toggleTheme} />
      <article id="guide" className="v2-guide" tabIndex={-1}>
        <header>
          <nav aria-label="Breadcrumb">
            <Link to="/features">All features</Link>
            <span aria-hidden="true">/</span>
            <Link to="/features/inbox">Inbox</Link>
          </nav>
          <h1>Process multiple captures together</h1>
          <p>
            Select the captures that need the same action in MemryNote on desktop. Tag them in
            place, snooze or archive them, or file them together to one folder.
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
