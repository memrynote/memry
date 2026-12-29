import './apple-journal-illustration.css'

type Frame = 'selection' | 'note'

export function AppleJournalIllustration({ frame }: { frame: Frame }) {
  const selecting = frame === 'selection'

  return (
    <figure className="apple-journal-art">
      <div className="apple-journal-art-label">
        <span>Lisbon · Field notes</span>
        <span>Illustration · synthetic data</span>
      </div>
      <div className="apple-journal-art-window">
        <div className="apple-journal-art-chrome">
          <b>MemryNote</b>{' '}
          <span>{selecting ? 'Settings / Import' : 'Collections / Apple Journal'}</span>
        </div>
        {selecting ? (
          <div className="apple-journal-art-panels">
            <div className="apple-journal-art-pane">
              <b className="apple-journal-art-title">Import from Apple Journal</b>
              <p>Import an Apple Journal HTML export as dated notes</p>
              <div className="apple-journal-art-pick">
                <span>Choose file…</span> <small>2 files selected</small>
              </div>
              <div className="apple-journal-art-actions">
                <span>Cancel</span> <strong>Start import</strong>
              </div>
            </div>
            <div className="apple-journal-art-rail">
              <b>Example selection</b>
              <div className="apple-journal-art-selected">2024-11-03.html</div>
              <div className="apple-journal-art-selected">2024-11-04.html</div>
              <div>index.html · not selected</div>
            </div>
          </div>
        ) : (
          <div className="apple-journal-art-panels apple-journal-art-result">
            <div className="apple-journal-art-rail">
              <b>Apple Journal</b>
              <div className="apple-journal-art-selected">2024-11-03</div>
              <div>2024-11-04</div>
            </div>
            <div className="apple-journal-art-pane">
              <b className="apple-journal-art-title">2024-11-03</b>
              <dl>
                <div>
                  <dt>date</dt>
                  <dd>2024-11-03</dd>
                </div>
                <div>
                  <dt>location</dt>
                  <dd>true</dd>
                </div>
              </dl>
              <p>At the Lisbon print shop, the cream stock was readable in the window light.</p>
              <p>
                Tell Jo to compare it under the warm counter lamp before we choose paper for the
                pickup labels.
              </p>
              <blockquote>What detail do you want to remember?</blockquote>
            </div>
          </div>
        )}
      </div>
      <figcaption>
        {selecting
          ? 'Select the two entry files and leave the index in the export folder.'
          : 'Maya can reuse the lighting observations. The text and reflection are in an ordinary note.'}
      </figcaption>
    </figure>
  )
}
