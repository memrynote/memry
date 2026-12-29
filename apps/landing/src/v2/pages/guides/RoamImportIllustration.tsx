import './roam-import-illustration.css'

export function RoamImportIllustration({ frame }: { frame: 'source' | 'outline' }) {
  const source = frame === 'source'

  return (
    <figure className="roam-import-art">
      <div className="roam-import-label">
        <strong>Illustration · synthetic data</strong>
        <span>{source ? '01 · Source selected' : '02 · Note reopened'}</span>
      </div>
      <div className="roam-import-stage" aria-hidden="true">
        <div className="roam-import-chrome">{source ? 'Settings / Import' : 'Collections'}</div>
        {source ? (
          <div className="roam-import-settings">
            <div className="roam-import-dialog">
              <strong>Import from Roam</strong>
              <small>Import a Roam Research graph (.json) with nested outlines</small>
              <div className="roam-import-picker">
                <span>Choose file…</span>
                <small>1 file selected</small>
              </div>
              <div className="roam-import-action">
                <span>Start import</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="roam-import-note">
            <small>Roam / Studio North / Proofs</small>
            <strong>Print handoff</strong>
            <ul>
              <li>
                Friday proof pass
                <ul>
                  <li>Use uncoated stock so pencil marks stay visible.</li>
                  <li className="roam-import-check">
                    <span>✓</span> Mark the crop at 3 mm
                  </li>
                  <li className="roam-import-check">
                    <span /> Send the marked proof to Nina
                  </li>
                </ul>
              </li>
            </ul>
          </div>
        )}
      </div>
      <figcaption>
        <span className="sr-only">
          {source
            ? 'The Import from Roam dialog shows one local JSON file selected and Start import available. '
            : 'Print handoff under Roam, Studio North, Proofs. Under Friday proof pass, the crop task is completed and sending the marked proof is still open. '}
        </span>
        {source
          ? 'The example file, studio-north.json, contains the Print handoff page.'
          : 'The stock decision and both checklist states stay beneath Friday proof pass.'}
      </figcaption>
    </figure>
  )
}
