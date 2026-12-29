import './voice-transcription-illustration.css'
import { Mic, Play } from 'lucide-react'

const scenes = {
  capture: {
    caption: 'The WAV is staged for capture',
    alt: 'Quick Capture shows winter-issue-cover.wav and the Mac capture shortcut, Command+Enter. No transcript has been created.'
  },
  transcript: {
    caption: 'Example of a completed transcript',
    alt: 'In the Inbox Voice view, the Winter Issue memo shows its audio player and a transcript about using a matte cover and bringing the gloss sample to the print proof.'
  }
}

export function VoiceTranscriptionIllustration({ frame }: { frame: keyof typeof scenes }) {
  const capture = frame === 'capture'
  const { caption, alt } = scenes[frame]

  return (
    <figure className="voice-transcription-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="voice-transcription-window" aria-hidden="true">
        <div className="voice-transcription-toolbar">{capture ? 'Quick Capture' : 'Inbox'}</div>
        {capture ? (
          <div className="voice-transcription-body">
            <div className="voice-transcription-field">
              <Mic /> <span>winter-issue-cover.wav</span>
            </div>
            <div className="voice-transcription-shortcuts">
              <span>
                <kbd>Esc</kbd> close
              </span>
              <span>
                <kbd>⌘ ↵</kbd> capture
              </span>
            </div>
          </div>
        ) : (
          <div className="voice-transcription-inbox">
            <div className="voice-transcription-list">
              <strong>Voice</strong>
              <span>Use the matte cover for Winter Issue.</span>
              <span>Check the fold on the mockup.</span>
            </div>
            <div className="voice-transcription-body">
              <strong>Use the matte cover for Winter Issue.</strong>
              <div className="voice-transcription-field">
                <Play />
                <span className="voice-transcription-waveform">
                  {[7, 12, 6, 18, 14, 9, 5, 16, 11, 4, 13, 15, 10, 3, 8].map((height) => (
                    <span key={height} style={{ blockSize: height }} />
                  ))}
                </span>
                <span className="voice-transcription-time">0:00 / 0:07</span>
              </div>
              <div className="voice-transcription-text">
                <strong>Transcription</strong>
                <p>
                  Use the matte cover for Winter Issue. Keep the gloss sample for comparison at the
                  print proof.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </figure>
  )
}
