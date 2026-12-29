import './csv-import-illustration.css'

export function CsvImportIllustration({ frame }: { frame: 'preview' | 'note' }) {
  const preview = frame === 'preview'

  return (
    <figure className="csv-import-figure">
      <figcaption>
        <strong>{preview ? '01 · Check the preview' : '02 · Open the imported note'}</strong>
        <span>Illustration · synthetic data</span>
      </figcaption>
      <div className="csv-import-trail">{preview ? 'Settings / Import' : 'Collections / CSV'}</div>
      {preview ? (
        <div className="csv-import-panel">
          <strong className="csv-import-title">Import from CSV</strong>
          <div className="csv-import-pick">
            <span className="csv-import-control">Choose file…</span>
            <span>1 file selected</span>
          </div>
          <div className="csv-import-preview">
            <strong>winter-issue-paper.csv</strong>
            <p>2 notes · 1 skipped</p>
            <p>Cream uncoated · White recycled</p>
            <div className="csv-import-warnings">
              <strong>Warnings (3)</strong>
              <ul>
                <li>Skipped row with empty title (column “Title”)</li>
                <li>Columns: Title, Vendor, Status, Swatch note</li>
                <li>Title from “Title”; other columns saved as properties</li>
              </ul>
            </div>
          </div>
          <div className="csv-import-actions">
            <span className="csv-import-control">Cancel</span>
            <span className="csv-import-control csv-import-confirm">Import</span>
          </div>
        </div>
      ) : (
        <div className="csv-import-note">
          <ul className="csv-import-files" aria-label="Notes in CSV">
            <li>
              <strong>Cream uncoated</strong>
            </li>
            <li>White recycled</li>
          </ul>
          <div className="csv-import-panel">
            <strong className="csv-import-title">Cream uncoated</strong>
            <dl className="csv-import-properties">
              <div>
                <dt>Vendor</dt>
                <dd>Foldline Paper</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>Proof first</dd>
              </div>
              <div>
                <dt>Swatch_note</dt>
                <dd>Check the fold under warm light.</dd>
              </div>
            </dl>
            <p className="csv-import-empty">Empty note body</p>
          </div>
        </div>
      )}
    </figure>
  )
}
