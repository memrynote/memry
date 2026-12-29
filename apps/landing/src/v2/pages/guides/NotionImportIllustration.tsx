import { Archive, FileText, Image } from 'lucide-react'
import './notion-import-illustration.css'

const archiveFiles = [
  { name: 'Maya-Harbor-HTML-fixture.zip', icon: Archive },
  { name: 'Harbor Beta.html', icon: FileText },
  { name: 'Receipt copy.html', icon: FileText },
  { name: 'Payment states.html', icon: FileText },
  { name: 'counter-slip.png', icon: Image }
]

export function NotionImportIllustration({ frame }: { frame: 'archive' | 'destination' }) {
  const archive = frame === 'archive'
  return (
    <figure className="notion-import-figure">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{archive ? 'Before import' : 'Expected destinations'}</span>
        <span className="sr-only">
          {archive
            ? 'The synthetic Harbor Beta HTML ZIP contains a parent page, two subpages, and a PNG. The Import from Notion dialog shows Choose file… and Start import.'
            : 'Receipt copy is expected under Notion/Harbor Beta. A link to the exported Payment states page becomes a wikilink, and the counter-slip PNG becomes a copied attachment. No import was run.'}
        </span>
      </figcaption>
      {archive ? (
        <div className="notion-import-archive" aria-hidden="true">
          <div className="notion-import-files">
            <strong>Notion HTML export</strong>
            <ul>
              {archiveFiles.map(({ name, icon: Icon }) => (
                <li key={name}>
                  <Icon size={15} /> <code>{name}</code>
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
                <span>1 file selected</span>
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
