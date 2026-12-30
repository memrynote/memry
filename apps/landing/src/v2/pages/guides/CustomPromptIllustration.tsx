const original =
  'We need to determine how long a rider should wait before retrying a failed payment.'
const revision = 'Nina, how long should a rider wait before retrying a failed payment?'

const frames = {
  write: {
    caption: 'A one-off instruction, before submission',
    alt: 'The failed-payment sentence is selected in Checkout review. The Inline AI field contains “Ask Nina this as a question.”'
  },
  review: {
    caption: 'Handwritten example, not model output',
    alt: 'The original sentence is struck through and a new question for Nina appears below it. The review menu offers Accept and Revert; neither has been chosen.'
  }
}

export function CustomPromptIllustration({ frame }: { frame: keyof typeof frames }) {
  const { caption, alt } = frames[frame]
  const reviewing = frame === 'review'

  return (
    <figure className="custom-prompt-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="custom-prompt-window" aria-hidden="true">
        <div className="custom-prompt-context">Harbor / Checkout review</div>
        <div className="custom-prompt-note">
          <div className="custom-prompt-title">Checkout review</div>
          <strong>Follow-up</strong>
          <div>
            {reviewing ? (
              <>
                <del>{original}</del>
                <br />
                <ins>{revision}</ins>
              </>
            ) : (
              <mark>{original}</mark>
            )}
          </div>
          <div className="custom-prompt-menu">
            {reviewing ? (
              <>
                <div className="custom-prompt-placeholder">Ask AI anything…</div>
                <div className="custom-prompt-choice">Accept</div>
                <div className="custom-prompt-choice">Revert</div>
              </>
            ) : (
              <div className="custom-prompt-input">Ask Nina this as a question.</div>
            )}
          </div>
          <div className="custom-prompt-follow-up">
            Keep the failed-payment state in the review.
          </div>
        </div>
      </div>
    </figure>
  )
}
