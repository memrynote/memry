export function LensDocumentIllustration({ stage }: { stage: 'review' | 'attachment' }) {
  const review = stage === 'review'

  return (
    <figure className="lens-document-illustration">
      <div className="lens-document-folio">
        <strong>{review ? '01 / After Scan document' : '02 / After Save and View'}</strong>
        <span>Illustration · synthetic data</span>
      </div>
      <div className="lens-document-scene" aria-hidden="true">
        <div className="lens-document-heading">{review ? 'Review scan' : 'Harbor'}</div>
        {!review && (
          <div className="lens-document-note">
            <div className="lens-document-title">Oak Bakery receipt</div>
            <div className="lens-document-file">
              <span>PDF</span> <strong>Oak Bakery receipt.pdf</strong>
            </div>
          </div>
        )}
        <div className="lens-document-work">
          <div className="lens-document-bed">
            <div className="lens-document-paper">
              <strong>Oak Bakery</strong>
              <div>
                Order {review ? 'K47M' : <mark>K47M</mark>}
                <br />
                Collect at 10:30
              </div>
              <div>Total paid €8.50</div>
            </div>
            <span>{review ? '1 page' : 'PDF excerpt'}</span>
          </div>
          {review && (
            <dl className="lens-document-settings">
              <div>
                <dt>Save as</dt>
                <dd>Searchable PDF</dd>
              </div>
              <div>
                <dt>Save to</dt>
                <dd>New Note</dd>
              </div>
              <div>
                <dt>Note title</dt>
                <dd>Oak Bakery receipt</dd>
              </div>
              <div>
                <dt>Folder</dt>
                <dd>Harbor</dd>
              </div>
            </dl>
          )}
        </div>
        {review && (
          <div className="lens-document-footer">
            <span>Save</span>
          </div>
        )}
      </div>
      <figcaption>
        {review
          ? 'Review scan shows one Oak Bakery receipt for order K47M, with Searchable PDF selected and New Note in Harbor as the destination.'
          : 'The Harbor note contains Oak Bakery receipt.pdf. The PDF excerpt highlights order K47M and shows the 10:30 pickup time.'}
      </figcaption>
    </figure>
  )
}
