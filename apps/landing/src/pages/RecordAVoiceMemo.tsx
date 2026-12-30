import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'

const illustrations = {
  recording: {
    title: 'Recording in progress',
    height: 684,
    compactHeight: 782,
    alt: 'The Inbox recorder shows a red indicator, a 0:12 timer, level bars, and the Cancel recording and Stop recording controls.'
  },
  'saved-voice': {
    title: 'Saved recording in the Inbox',
    height: 478,
    compactHeight: 728,
    alt: 'Voice memo (0:12) is selected under Voice. Its detail shows Play, a waveform, and a total duration of 0:12.'
  }
}

function VoiceMemoIllustration({ frame }: { frame: keyof typeof illustrations }) {
  const { title, height, compactHeight, alt } = illustrations[frame]
  const base = `/guides/record-a-voice-memo/${frame}`
  return (
    <figure aria-label={title} className="my-6">
      <a href={`${base}.webp`} className="block cursor-zoom-in">
        <picture className="block">
          <source
            media="(max-width: 679px)"
            srcSet={`${base}-compact.webp`}
            width="712"
            height={compactHeight}
          />
          <img src={`${base}.webp`} width="1328" height={height} alt={alt} className="!my-0" />
        </picture>
      </a>
      <figcaption className="mt-2 text-sm">Illustration · synthetic data</figcaption>
    </figure>
  )
}

const sections = [
  {
    id: 'prepare-to-record',
    title: 'Prepare to record',
    content: (
      <>
        <p>
          Open a vault in the desktop app. In <strong>Settings → AI &amp; Agents</strong>, turn on{' '}
          <strong>Enable AI Features</strong> to show the Inbox microphone. Under{' '}
          <strong>Models → Voice memos → Transcribe with</strong>, choose a provider. For{' '}
          <strong>Local</strong>, download the <strong>Voice transcription</strong> model under{' '}
          <strong>On-device models</strong>. For <strong>OpenAI</strong>, set your{' '}
          <strong>OpenAI API Key</strong>. If the provider isn’t ready, the microphone opens AI
          settings instead of recording.
        </p>
        <p className="mt-4">
          Select a working microphone and allow MemryNote to use it. If you see{' '}
          <strong>Microphone access denied</strong>, the recorder’s <strong>Settings</strong> button
          opens microphone privacy settings on macOS and Windows. On Linux, check your input device
          in system sound settings.
        </p>
      </>
    )
  },
  {
    id: 'record-and-stop',
    title: 'Record and stop',
    content: (
      <>
        <ol>
          <li>
            Open <strong>Inbox</strong>. In the <strong>Inbox</strong> tab, click the microphone
            labeled <strong>Record voice memo</strong> beside the capture field.
          </li>
          <li>
            Speak once the red recording indicator and timer appear. While working on the Night Bus
            EP, Maya wants to remember to keep the first verse dry and leave the breath at 0:18.
          </li>
          <li>
            Click <strong>Stop recording</strong> to save. If you’re not focused in a text input,
            press <kbd>Enter</kbd> or <kbd>Space</kbd> to save. Press <kbd>Esc</kbd> or click{' '}
            <strong>Cancel recording</strong> to discard it. The recorder stops at five minutes.
          </li>
        </ol>
        <VoiceMemoIllustration frame="recording" />
      </>
    )
  },
  {
    id: 'open-the-recording',
    title: 'Open the recording',
    content: (
      <>
        <ol start={4}>
          <li>
            In <strong>Inbox</strong>, open the new item. To narrow the list, choose{' '}
            <strong>Filter by type → Voice</strong>. The initial title includes the duration, such
            as <strong>Voice memo (0:12)</strong>. Your naming settings can change it after
            transcription.
          </li>
          <li>
            Click <strong>Play</strong> in the item detail to listen. You don’t have to wait for a
            transcript.
          </li>
        </ol>
        <VoiceMemoIllustration frame="saved-voice" />
        <p>
          MemryNote saves the recording as a WAV attachment in your vault. If you use sync, the
          attachment can sync to your other devices. Transcription runs separately:{' '}
          <strong>Local</strong> processes audio on your device, and <strong>OpenAI</strong> sends
          the audio to OpenAI. A failed transcription doesn’t delete the recording.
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
          <Link to="/features/filter-and-search-the-inbox">Filter and search the inbox</Link>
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
  window.addEventListener('resize', update, { passive: true })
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

export function RecordAVoiceMemoPage() {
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
      <PageHead page="recordAVoiceMemo" />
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
          <h1>Record a voice memo</h1>
          <p>
            Speak a quick thought into the desktop Inbox, then open the saved memo to play it back.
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
