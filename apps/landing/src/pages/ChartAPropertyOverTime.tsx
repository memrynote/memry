import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const description =
  'Plot a Number property from your Journal in a desktop note, leave missing days blank, and open the entry behind any recorded point.'
const media = '/guides/chart-a-property-over-time'

function GuideShot({
  file,
  alt,
  width,
  height
}: {
  file: string
  alt: string
  width: number
  height: number
}) {
  const src = `${media}/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width={width} height={height} alt={alt} loading="lazy" />
    </a>
  )
}

const sections = [
  {
    id: 'record-a-number',
    title: 'Record a number in Journal',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Journal</strong> in the desktop app and go to a day you want to log.
          </li>
          <li>
            Below the date, use <strong>Add details</strong> → <strong>Add property</strong> to
            create a <strong>Number</strong> property named <strong>Energy</strong>. Enter a value,
            such as <strong>4</strong> on December 16.
          </li>
          <li>
            Add the same property to other days you want to compare. Use the same scale each time;
            in this example, Maya logs energy from 1 to 5.
          </li>
        </ol>
        <p>
          Maya wants to see how her energy varied while preparing the Studio North winter issue. She
          records the numbers in Journal, where she also notes that Lea chose the red ad and that
          she checked the proof with a ruler. Keep the number in the property row: writing “energy
          4” in the entry body won’t give the chart a value to plot.
        </p>
      </>
    )
  },
  {
    id: 'insert-a-chart',
    title: 'Insert a Chart block',
    content: (
      <>
        <ol start={4}>
          <li>
            Open the note where you want to see the trend. Maya uses <strong>Winter issue</strong>,
            the note with the proof dimensions and delivery plan.
          </li>
          <li>
            On an empty line, type <kbd>/chart</kbd>. In the menu, select <strong>Chart</strong>,
            not <strong>Diagram</strong>. In the example below, Chart is under{' '}
            <strong>Best match</strong>. It’s the one that plots a property over time.
          </li>
        </ol>
        <GuideShot
          file="chart-menu"
          width={680}
          height={423}
          alt="The slash menu in Winter issue shows Chart as the best match and Diagram as a separate result."
        />
      </>
    )
  },
  {
    id: 'choose-what-to-plot',
    title: 'Choose what to plot',
    content: (
      <>
        <ol start={6}>
          <li>
            Leave the source set to <strong>Journal</strong>. In the chart settings, select{' '}
            <strong>Energy</strong> under <strong>Property</strong>. A Number property suggests a{' '}
            <strong>Line</strong> chart.
          </li>
          <li>
            Set <strong>Range</strong> to include your entries. The line starts with{' '}
            <strong>Last 30 days</strong>, ending today. Under <strong>Missing days</strong>, keep{' '}
            <strong>Leave a gap</strong> so a day you didn’t log doesn’t look like a score of zero.
          </li>
        </ol>
        <GuideShot
          file="chart-settings"
          width={490}
          height={350}
          alt="The Journal chart settings show Energy selected as a Number, Line marked Suggested, and Missing days set to Leave a gap."
        />
        <p>
          If you don’t see Energy, go back to Journal and check that at least one entry inside the
          range has a value in the Number property. The chart reads the date of each Journal entry,
          not the day you last edited it.
        </p>
      </>
    )
  },
  {
    id: 'open-the-source-entry',
    title: 'Read the line and open a day',
    content: (
      <>
        <ol start={8}>
          <li>
            Move the pointer over a recorded point to see its date and value. The line breaks on
            December 15 because Maya left Energy blank, even though there’s a Journal entry that
            day.
          </li>
          <li>
            Click the December 16 point. Journal opens on that date, where <strong>Energy</strong>{' '}
            is <strong>4</strong> and Maya’s note about the red ad links back to{' '}
            <strong>Winter issue</strong>.
          </li>
        </ol>
        <GuideShot
          file="energy-chart"
          width={680}
          height={372}
          alt="The Energy line breaks at December 15, and the December 16 point shows a score of 4."
        />
        <GuideShot
          file="opened-journal-day"
          width={680}
          height={459}
          alt="The December 16 Journal entry shows Energy 4 and links to Winter issue in the notes about the red ad."
        />
      </>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/insert-blocks-with-slash-commands">
            Insert blocks with slash commands
          </Link>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/journal/daily-entries#tracking-a-property`}>
            Track a property in Journal
          </a>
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

export function ChartAPropertyOverTimePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <>
      <PageHead page="chartAPropertyOverTime" />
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
              <Link to="/features/notes">Notes</Link>
            </nav>
            <h1>Chart a property over time</h1>
            <p>{description}</p>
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
