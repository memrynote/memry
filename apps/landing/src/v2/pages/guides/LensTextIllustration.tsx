const frames = {
  preview: {
    caption: 'Before Insert',
    description:
      'A drawn paper slip reads “Meet by the clock.” Scan text previews the same words at the cursor in Lisbon Itinerary. Insert is still available.'
  },
  result: {
    caption: 'After Insert and edit',
    description:
      'Lisbon Itinerary contains the editable paragraph “Meet by the clock at Rossio.” There is no attachment.'
  }
}

export function LensTextIllustration({ frame }: { frame: keyof typeof frames }) {
  const preview = frame === 'preview'
  const { caption, description } = frames[frame]

  return (
    <figure className="lens-text-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{description}</span>
      </figcaption>
      <div className="lens-text-window" aria-hidden="true">
        <div className="lens-text-toolbar">{preview ? 'Scan text' : 'Note editor'}</div>
        <div className="lens-text-note">
          <p className="lens-text-folder">Lisbon</p>
          <p className="lens-text-title">Lisbon Itinerary</p>
          <p className="lens-text-plan">Day two · train from Rossio</p>
          {preview ? (
            <p>
              <span className="lens-text-preview">Meet by the clock</span>
            </p>
          ) : (
            <p>
              Meet by the clock <mark>at Rossio</mark>.
            </p>
          )}
        </div>
        {preview && (
          <div className="lens-text-camera">
            <div>
              <p>Paper slip · drawn example</p>
              <p className="lens-text-paper">Meet by the clock</p>
            </div>
            <span className="lens-text-action">Insert</span>
          </div>
        )}
      </div>
    </figure>
  )
}
