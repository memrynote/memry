import '@/v2/v2.css'
import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { LANDING_ANCHOR_SCROLL_OPTIONS, scrollToLandingTarget } from '@/lib/smooth-scroll'
import { V2Footer } from '@/v2/components/V2Footer'
import { V2Nav } from '@/v2/components/V2Nav'
import { useV2Theme } from '@/v2/lib/use-v2-theme'
import { VoiceTranscriptionIllustration } from '@/v2/pages/guides/VoiceTranscriptionIllustration'

const sections = [
  {
    id: 'choose-local-transcription',
    title: 'Choose local transcription',
    content: (
      <>
        <p className="mb-4">
          You need the desktop app, an existing WAV with speech, and the full local model for your
          app version. These settings labels are for desktop v2026-12-17.
        </p>
        <ol>
          <li>
            Open <strong>Settings → AI &amp; Agents</strong> and turn on{' '}
            <strong>Enable AI Features</strong>. In <strong>Models</strong>, go to{' '}
            <strong>Voice memos → Transcribe with</strong> and select <strong>Local</strong>. Set{' '}
            <strong>Spoken language</strong> to the language in the recording. Local Whisper uses
            English if you leave it at <strong>Default</strong>.
          </li>
          <li>
            Under <strong>On-device models → Voice transcription</strong>, click{' '}
            <strong>Download</strong> if Whisper Small isn’t installed. Finish downloading on this
            device before going offline. This release needs its full Whisper Small model cache; the
            status badge by itself doesn’t guarantee the files are intact.
          </li>
        </ol>
        <p className="mt-4">
          <strong>OpenAI</strong> in <strong>Transcribe with</strong> is a separate cloud option. It
          needs an API key and internet access, and sends the audio to OpenAI for transcription. You
          don’t need an API key for <strong>Local</strong>.
        </p>
      </>
    )
  },
  {
    id: 'import-an-existing-wav',
    title: 'Import an existing WAV',
    content: (
      <>
        <ol start={3}>
          <li>
            Open <strong>Quick Capture</strong> with <kbd>Cmd+Shift+Space</kbd> on macOS or{' '}
            <kbd>Ctrl+Shift+Space</kbd> on Windows or Linux. Drop the WAV into the window so its
            filename appears in the input. Studio North’s example is{' '}
            <code>winter-issue-cover.wav</code>. You don’t need the microphone.
          </li>
          <li>
            With the input focused, press <kbd>Cmd+Enter</kbd> on macOS or <kbd>Ctrl+Enter</kbd> on
            Windows or Linux. Submitting queues transcription; dropping the file alone doesn’t. If
            MemryNote opens settings instead, finish local setup, reopen{' '}
            <strong>Quick Capture</strong>, drop the WAV again, and submit.
          </li>
        </ol>
        <VoiceTranscriptionIllustration frame="capture" />
      </>
    )
  },
  {
    id: 'read-the-transcript',
    title: 'Read the transcript in the Inbox',
    content: (
      <>
        <ol start={5}>
          <li>
            In <strong>Inbox</strong>, choose <strong>Voice</strong> and open the new memo. Its
            title can differ from the WAV filename. If you see{' '}
            <strong>Awaiting transcription...</strong> or <strong>Transcribing audio...</strong>,
            wait for the text to appear under <strong>Transcription</strong>, beside the audio
            player.
          </li>
          <li>
            Check the text against the audio. If you see <strong>Transcription failed</strong>, fix
            the local setup and confirm <strong>Transcribe with</strong> is still set to{' '}
            <strong>Local</strong> before choosing <strong>Retry</strong>. A player without text
            doesn’t mean the transcript is ready.
          </li>
        </ol>
        <VoiceTranscriptionIllustration frame="transcript" />
        <p>
          If you can’t set up local transcription, capture the key points as text in the Inbox
          instead. That won’t create an audio transcript.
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
          <Link to="/features/record-a-voice-memo">Record a voice memo</Link>
        </li>
        <li>
          <Link to="/features/capture-an-idea-in-the-inbox">Capture an idea in the inbox</Link>
        </li>
        <li>
          <Link to="/features/filter-and-search-the-inbox">Filter and search the inbox</Link>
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

export function TranscribeVoiceMemosOnYourDevicePage() {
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
      <PageHead page="transcribeVoiceMemosOnYourDevice" />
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
          <h1>Transcribe voice memos on your device</h1>
          <p>Turn an existing WAV into text and read it beside the audio in your desktop Inbox.</p>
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
