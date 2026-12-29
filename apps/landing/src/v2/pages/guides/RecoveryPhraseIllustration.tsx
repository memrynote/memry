import { Copy, Download, KeyRound } from 'lucide-react'
import './recovery-phrase-illustration.css'

const wordPositions = Array.from({ length: 24 }, (_, index) => index + 1)
const requestedPositions = [4, 12, 21]

const frames = {
  save: {
    title: 'Save your recovery phrase',
    caption: 'All 24 positions are masked',
    alt: "Save your recovery phrase shows 24 numbered positions, all masked, and the I've saved my recovery phrase control."
  },
  confirm: {
    title: 'Confirm your recovery phrase',
    caption: 'Three example positions, with answers masked',
    alt: 'Confirm your recovery phrase shows three numbered word fields with masked values, followed by Back and Verify.'
  }
}

export function RecoveryPhraseIllustration({ frame }: { frame: keyof typeof frames }) {
  const saving = frame === 'save'
  const { title, caption, alt } = frames[frame]

  return (
    <figure className="recovery-phrase-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="recovery-phrase-panel" aria-hidden="true">
        <div className="recovery-phrase-heading">
          <KeyRound />
          <div>{title}</div>
        </div>
        {saving ? (
          <>
            <div className="recovery-phrase-positions">
              {wordPositions.map((position) => (
                <div key={position} className="recovery-phrase-slot">
                  <span>{position}</span>
                  <span className="recovery-phrase-mask" />
                </div>
              ))}
            </div>
            <div className="recovery-phrase-actions">
              <span>
                <Copy /> Copy
              </span>
              <span>
                <Download /> Download
              </span>
              <strong>I've saved my recovery phrase</strong>
            </div>
          </>
        ) : (
          <>
            <div className="recovery-phrase-prompts">
              {requestedPositions.map((position) => (
                <div key={position}>
                  Word #{position}
                  <div className="recovery-phrase-slot">
                    <span className="recovery-phrase-mask" />
                  </div>
                </div>
              ))}
            </div>
            <div className="recovery-phrase-actions">
              <span>Back</span>
              <strong>Verify</strong>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
