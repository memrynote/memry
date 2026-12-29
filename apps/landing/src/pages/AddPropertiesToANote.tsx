import '@/v2/v2.css'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { DOCS_URL } from '@/lib/constants'
import { LANDING_ANCHOR_SCROLL_OPTIONS } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

function PropertyScreenshot({
  file,
  width,
  height,
  alt
}: {
  file: string
  width: number
  height: number
  alt: string
}) {
  const src = `/guides/add-properties-to-a-note/${file}.webp`
  return (
    <a href={src} className="block cursor-zoom-in">
      <img src={src} width={width} height={height} alt={alt} />
    </a>
  )
}

const sections = [
  {
    id: 'add-a-property',
    title: 'Add a property and set its value',
    content: (
      <>
        <p>
          Open a note you can edit in the desktop app. Maya needs two copies of the red Winter Issue
          cover proof: one for Lea to mark up and one for the studio archive. She puts the copy
          count above the note body, where she can find it without rereading the print specs.
        </p>
        <ol>
          <li>
            Open <strong>Red cover proof</strong>. Hover below the title, click{' '}
            <strong>Add details</strong>, then choose <strong>Add property</strong>. If the note
            already shows properties, use <strong>Add property</strong> below the rows instead.
          </li>
        </ol>
        <PropertyScreenshot
          file="add-property"
          width={415}
          height={192}
          alt="The Add details menu for Red cover proof shows Add property."
        />
        <ol start={2}>
          <li>
            In <strong>Property name</strong>, type <code>Proof copies</code>. Choose{' '}
            <strong>Number</strong> under <strong>Type</strong>.
          </li>
          <li>
            In the new row, click the value if it is not already active. Enter <code>2</code> and
            press <kbd>Enter</kbd>.
          </li>
        </ol>
        <PropertyScreenshot
          file="choose-number"
          width={400}
          height={324}
          alt="Proof copies is entered as the property name, with Number available in the type list."
        />
        <p>
          The row reads <strong>Proof copies</strong> with <strong>2</strong> beside it. The name
          identifies the field, the type makes the value a number, and the value belongs to this
          note. Enter <code>2</code>, not <code>2 copies</code>.
        </p>
      </>
    )
  },
  {
    id: 'reuse-a-property',
    title: 'Reuse a property from your vault',
    content: (
      <>
        <ol start={4}>
          <li>
            Click <strong>Add property</strong> again and type <code>Stage</code>.
          </li>
          <li>
            Choose <strong>Stage</strong> under <strong>Existing properties</strong>. It keeps its{' '}
            <strong>Select</strong> type and its existing choices.
          </li>
        </ol>
        <PropertyScreenshot
          file="reuse-stage"
          width={272}
          height={152}
          alt="Searching for Stage lists an existing Select property in the vault."
        />
        <ol start={6}>
          <li>
            Open the value picker if it is closed. Choose <strong>In review</strong> while Lea
            checks the proof.
          </li>
        </ol>
        <p>
          Reopen the note to find both the copy count and the <strong>In review</strong> chip.
          Reusing <strong>Stage</strong> does not copy another note&apos;s value. Changing the proof
          to <strong>In review</strong> leaves <strong>East Quay Library</strong> at{' '}
          <strong>Draft</strong>, even though both notes use the same choices.
        </p>
        <PropertyScreenshot
          file="saved-properties"
          width={656}
          height={503}
          alt="Red cover proof shows Proof copies set to 2 and a Stage chip labeled In review."
        />
      </>
    )
  },
  {
    id: 'choose-a-type',
    title: 'Choose the type that fits the value',
    content: (
      <ul className="space-y-2">
        <li>
          Use <strong>Text</strong> for a printer&apos;s reference with letters, or{' '}
          <strong>Number</strong> for a quantity you want to sort numerically.
        </li>
        <li>
          Use <strong>Date</strong> for one calendar day or <strong>Checkbox</strong> for a yes or
          no value.
        </li>
        <li>
          Use <strong>Select</strong> for one choice such as <strong>In review</strong>, or{' '}
          <strong>Multiselect</strong> when several choices can apply at once. Use{' '}
          <strong>Status</strong> for one workflow stage at a time.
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
          <a href={`${DOCS_URL}/user-guide/notes/properties-tags#properties-panel`}>
            See all property types and manage shared definitions
          </a>
        </li>
        <li>
          <a href={`${DOCS_URL}/user-guide/folder-view`}>Sort and filter notes in Folder View</a>
        </li>
        <li>
          <Link to="/features/create-a-note">Create a note</Link>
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
    const scrollMargin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const anchorLine = scrollMargin - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > Math.max(readingLine, anchorLine)) break
    current = id
  }
  return current
}

export function AddPropertiesToANotePage() {
  const { theme, toggleTheme } = useV2Theme()
  const activeId = useSyncExternalStore(subscribeToViewport, currentSection, () => sections[0].id)

  const contents = sections.map(({ id, title }) => (
    <a key={id} href={`#${id}`} aria-current={id === activeId ? 'location' : undefined}>
      {title}
    </a>
  ))

  return (
    <div className="v2-root" data-v2-theme={theme}>
      <PageHead page="addPropertiesToANote" />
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
          <h1>Add properties to a note</h1>
          <p>
            Keep a quantity or review stage above your note on desktop. Add a field of your own or
            reuse a field already defined in your vault.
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
