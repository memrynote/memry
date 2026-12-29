import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const media = '/guides/track-habits-with-journal-properties'

const sections = [
  {
    id: 'add-a-habit',
    title: 'Add a checkbox to a Journal day',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Journal</strong> in MemryNote on desktop and go to the day you want to
            record.
          </li>
          <li>
            Below the date, choose <strong>Add details</strong> → <strong>Add property</strong>. If
            the day already shows a <strong>Properties</strong> section, use{' '}
            <strong>Add property</strong> there.
          </li>
          <li>
            Enter a name such as <strong>Screen-free walk</strong> and choose{' '}
            <strong>Checkbox</strong>. Check the box if you did it.
          </li>
        </ol>
        <p>
          On December 11, Maya took a screen-free walk by the water. She checked it off and wrote
          what she heard at the ferry stop in the same entry, next to her link to{' '}
          <strong>Night Bus brief</strong>.
        </p>
        <a href={`${media}/checked-property.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/checked-property.webp`}
            width="680"
            height="438"
            alt="The December 11 Journal entry shows Screen-free walk checked above Maya’s note about walking by the water."
          />
        </a>
      </>
    )
  },
  {
    id: 'record-other-days',
    title: 'Use the same property on other days',
    content: (
      <ol start={4}>
        <li>
          On another day, open <strong>Add property</strong>, search for{' '}
          <strong>Screen-free walk</strong>, and select the existing property.
        </li>
        <li>
          Check it if you went for a walk. Leave the checkbox unchecked to record that you didn’t,
          or leave the property off the entry if you didn’t log the habit that day.
        </li>
      </ol>
    )
  },
  {
    id: 'open-history',
    title: 'Review the last 13 weeks',
    content: (
      <>
        <ol start={6}>
          <li>
            Hover over the property row and click the chart icon labeled{' '}
            <strong>Show history</strong>. The popup shows the last 13 weeks ending today, not the
            13 weeks ending on the entry you opened.
          </li>
          <li>
            Hover over a square to read its date and value. In Maya’s heatmap, December 11 says{' '}
            <strong>Done</strong>. Click that square to reopen the entry with the ferry-stop note.
          </li>
        </ol>
        <a href={`${media}/habit-history.webp`} className="block cursor-zoom-in">
          <img
            src={`${media}/habit-history.webp`}
            width="410"
            height="315"
            alt="Screen-free walk history shows a 13-week heatmap with two highlighted days and a Done tooltip on December 11."
            loading="lazy"
          />
        </a>
        <p>
          Numbers show up as a line. Checkboxes and Select properties use a heatmap. To keep a chart
          in a desktop note, choose <strong>Copy as chart block</strong> from the popup and paste it
          into the note.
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
          <Link to="/features/chart-a-property-over-time">Chart a property over time</Link>
        </li>
        <li>
          <Link to="/features/journal">Explore Journal</Link>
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

export function TrackHabitsWithJournalPropertiesPage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)
  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="trackHabitsWithJournalProperties" />
      <div className="v2-root" data-v2-theme={theme}>
        <a href="#guide" className="sr-only focus:not-sr-only">
          Skip to guide
        </a>
        <V2Nav theme={theme} onToggleTheme={toggleTheme} />
        <article id="guide" className="v2-guide" tabIndex={-1}>
          <header>
            <nav aria-label="Breadcrumb">
              <Link to="/features">All features</Link>
              <span aria-hidden="true">/</span>
              <Link to="/features/journal">Journal</Link>
            </nav>
            <h1>Track habits with journal properties</h1>
            <p>
              Record a habit in your desktop Journal, check which days you did it, and reopen the
              entry behind a day in the heatmap.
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
    </>
  )
}
