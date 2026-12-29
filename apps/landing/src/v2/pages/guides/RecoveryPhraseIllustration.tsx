import './recovery-phrase-illustration.css'

const positions = Array.from({ length: 24 }, (_, index) => index + 1)

export function RecoveryPhraseIllustration({ scene }: { scene: 'phrase' | 'note' }) {
  return (
    <figure className="guide-recovery-illustration">
      <figcaption>
        Illustration · synthetic data
        <span className="sr-only">
          {scene === 'phrase'
            ? '. The Enter your recovery phrase screen shows 24 redacted positions and the Restore access control. No recovery words are visible.'
            : '. The Lisbon vault is open on Lisbon Itinerary, with the existing Rossio meeting plan visible.'}
        </span>
      </figcaption>
      <div className="recovery-window" aria-hidden="true">
        <div className="recovery-window-bar">
          MemryNote · {scene === 'phrase' ? 'Desktop' : 'Lisbon'}
        </div>
        {scene === 'phrase' ? (
          <div className="recovery-panel">
            <div className="recovery-title">Enter your recovery phrase</div>
            <p>Enter the 24 words you saved when you created your account.</p>
            <div className="recovery-grid">
              {positions.map((position) => (
                <span key={position}>
                  {position}
                  <i />
                </span>
              ))}
            </div>
            <div className="recovery-count">24 / 24 words</div>
            <div className="recovery-actions">
              <span>Back</span>
              <span>Restore access</span>
            </div>
          </div>
        ) : (
          <div className="recovery-workspace">
            <div className="recovery-sidebar">
              <div>Lisbon</div>
              <div>Lisbon Itinerary</div>
              <div>Lisbon Packing List</div>
            </div>
            <div className="recovery-panel">
              <div className="recovery-title">Lisbon Itinerary</div>
              <p>
                <strong>Day two · train from Rossio</strong>
                <br />
                Meet by the clock. Take the inland loop if the ridge disappears.
              </p>
            </div>
          </div>
        )}
      </div>
    </figure>
  )
}
