import { Archive } from 'lucide-react'

const archiveFiles = ['Maya-Harbor-HTML.zip', 'Harbor-Beta-Part-1.zip', 'Harbor-Beta-Part-2.zip']

export function NotionImportIllustration({ frame }: { frame: 'archive' | 'destination' }) {
  const archive = frame === 'archive'
  return (
    <figure className="notion-import-figure">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{archive ? 'Before import' : 'Expected destinations'}</span>
        <span className="sr-only">
          {archive
            ? 'The synthetic Harbor Beta HTML export contains two part ZIPs. In this illustration only the outer ZIP was extracted, and both part ZIPs are selected together in Import from Notion.'
            : 'Receipt copy is expected under Notion/Harbor Beta. A link to the exported Payment states page becomes a wikilink, and the counter-slip PNG becomes a copied attachment. No import was run.'}
        </span>
      </figcaption>
      {archive ? (
        <div className="notion-import-archive" aria-hidden="true">
          <div className="notion-import-files">
            <strong>Extract the outer ZIP only</strong>
            <ul>
              {archiveFiles.map((name) => (
                <li key={name}>
                  <Archive size={15} /> <code>{name}</code>
                </li>
              ))}
            </ul>
          </div>
          <div className="notion-import-settings">
            <p>Settings / Import</p>
            <div className="notion-import-dialog">
              <strong>Import from Notion</strong>
              <div className="notion-import-selection">
                <span className="notion-import-control">Choose file…</span>
                <span>2 files selected</span>
              </div>
              <div className="notion-import-footer">
                <span className="notion-import-control">Start import</span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div aria-hidden="true">
          <p className="notion-import-folder">Notion / Harbor Beta / Receipt copy</p>
          <dl className="notion-import-map">
            <div>
              <dt>Page</dt>
              <dd>Receipt copy.html → Receipt copy</dd>
            </div>
            <div>
              <dt>Page link</dt>
              <dd>
                <code>[[Payment states]]</code>
              </dd>
            </div>
            <div>
              <dt>Copied attachment</dt>
              <dd>
                <code>counter-slip.png</code>
              </dd>
            </div>
          </dl>
        </div>
      )}
    </figure>
  )
}
