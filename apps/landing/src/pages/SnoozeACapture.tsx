import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const mediaRoot = '/guides/snooze-a-capture'

const sections = [
  {
    id: 'choose-when-it-comes-back',
    title: 'Choose when it comes back',
    content: (
      <>
        <ol>
          <li>
            With your vault open in the desktop app, go to <strong>Inbox</strong> and find an
            unfiled capture you’ll need later. Snoozing doesn’t require sync.
          </li>
          <li>
            Hover over the capture and click its clock button, <strong>Snooze</strong>.
          </li>
          <li>
            Choose a preset, or select <strong>Pick Date &amp; Time</strong>. For a custom time,
            choose a day and a future time, check the preview, then click <strong>Snooze</strong>.
          </li>
        </ol>
        <p>
          Check the time under a preset before choosing it. If the follow-up needs to happen at a
          specific time, use the custom picker. Maya keeps a capture for the Take 4 speaker check
          and snoozes it until she can listen with June.
        </p>
        <a
          href={`${mediaRoot}/pick-date-and-time.webp`}
          className="block max-w-[452px] cursor-zoom-in"
        >
          <img
            src={`${mediaRoot}/pick-date-and-time.webp`}
            width="440"
            height="575"
            alt="Pick Date & Time shows December 29 selected and previews Today at 11:58 AM before snoozing."
          />
        </a>
      </>
    )
  },
  {
    id: 'find-the-snoozed-capture',
    title: 'Find the snoozed capture',
    content: (
      <>
        <ol start={4}>
          <li>
            The capture leaves the active list. To confirm its return time, click the alarm-clock
            button in the Inbox header, <strong>Show snoozed items</strong>.
          </li>
          <li>
            Find the capture and its scheduled time under <strong>Upcoming</strong>. Click the
            capture if you need to read it before then.
          </li>
          <li>
            Click <strong>Hide snoozed items</strong> to return to the active list. Look for the
            same capture there once the snooze ends.
          </li>
        </ol>
        <p>
          <strong>Upcoming</strong> also lists scheduled reminders. Look for the capture’s title
          rather than relying on the count in the header.
        </p>
        <a href={`${mediaRoot}/snoozed-upcoming.webp`} className="block cursor-zoom-in">
          <img
            src={`${mediaRoot}/snoozed-upcoming.webp`}
            width="802"
            height="168"
            alt="Upcoming lists Take 4: small-speaker check with June, scheduled for Dec 29 at 11:58 AM."
          />
        </a>
      </>
    )
  },
  {
    id: 'snooze-or-archive',
    title: 'When to snooze instead of archive',
    content: (
      <p>
        Snooze something you still need to act on. Archive it when you’re done and only need to find
        it later. If Maya still needs to listen to Take 4 with June, she snoozes the capture. Once
        they’ve listened, she can archive it.
      </p>
    )
  },
  {
    id: 'related-guides',
    title: 'Related guides',
    content: (
      <ul className="space-y-2">
        <li>
          <Link to="/features/capture-an-idea-in-the-inbox">Capture an idea in the inbox</Link>
        </li>
        <li>
          <Link to="/features/process-an-inbox-item">Process an inbox item</Link>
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
  let current = sections[0].id
  for (const { id } of sections) {
    const section = document.getElementById(id)
    if (!section) break
    const anchorOffset = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart)
    const anchorLine = anchorOffset - LANDING_ANCHOR_SCROLL_OPTIONS.offset + 1
    if (section.getBoundingClientRect().top > anchorLine) break
    current = id
  }
  return current
}

export function SnoozeACapturePage() {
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
      <PageHead page="snoozeACapture" />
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
          <h1>Snooze a capture</h1>
          <p>
            Take a capture out of your active Inbox on desktop and bring it back when you can act on
            it.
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
