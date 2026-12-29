import './selected-text-ai-illustration.css'

const frames = {
  selection: {
    caption: 'Select the sentence and find Fix Grammar',
    alt: 'The sentence “The shelf names changes every time a shipment arrives.” is selected. The excerpt shows Edit with AI, Improve Writing, and Fix Grammar. The print instruction is outside the selection.'
  },
  suggestion: {
    caption: 'Suggested edit · authored example',
    alt: 'In the example suggestion, “changes” is crossed out and “change” is inserted. The review menu shows Accept and Revert. The print instruction still says 2 × 6 inches.'
  },
  applied: {
    caption: 'Applied edit · authored example',
    alt: 'The example after acceptance reads “The shelf names change every time a shipment arrives.” The neighboring print instruction still says 2 × 6 inches.'
  }
}

export function SelectedTextAiIllustration({ frame }: { frame: keyof typeof frames }) {
  const { caption, alt } = frames[frame]

  return (
    <figure className="selected-text-ai-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="selected-text-ai-window" aria-hidden="true">
        <div className="selected-text-ai-bar">Tide Books / Bookshop brief</div>
        <div className="selected-text-ai-note">
          <strong>Bookshop brief</strong>
          {frame === 'selection' && (
            <div className="selected-text-ai-controls">
              <strong>Edit with AI</strong>
              <span>Improve Writing</span>
              <mark>Fix Grammar</mark>
            </div>
          )}
          {frame === 'selection' ? (
            <p>
              <mark>The shelf names changes every time a shipment arrives.</mark>
            </p>
          ) : (
            <p>
              The shelf names{' '}
              {frame === 'suggestion' ? (
                <>
                  <del>changes</del> <ins>change</ins>
                </>
              ) : (
                'change'
              )}{' '}
              every time a shipment arrives.
            </p>
          )}
          {frame === 'suggestion' && (
            <div className="selected-text-ai-controls">
              <mark>Accept</mark>
              <span>Revert</span>
            </div>
          )}
          <p>
            Print at <strong>2 × 6 inches</strong>, no scaling. Trim off the white margin.
          </p>
        </div>
      </div>
    </figure>
  )
}
