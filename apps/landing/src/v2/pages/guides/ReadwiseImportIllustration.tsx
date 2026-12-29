import { BookOpen, FileText, Folder } from 'lucide-react'

const scenes = {
  preview: {
    title: 'First-import preview',
    description:
      'The preview shows three highlights across two sources. Books and Articles are on with one source each. Saved Reader documents is off. The folder is /Readwise, the layout is By category, and the action says Import 2 books.'
  },
  notes: {
    title: 'Expected notes after import',
    description:
      'Readwise contains one note in Books and another in Articles. The open book note shows two dated excerpts, with Readwise location labels Page 10 and Page 20 in order.'
  }
}

export function ReadwiseImportIllustration({ scene }: { scene: keyof typeof scenes }) {
  const { title, description } = scenes[scene]

  return (
    <figure className="readwise-import-illustration" data-ui>
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{title}</span>
        <span className="sr-only">{description}</span>
      </figcaption>
      <div className="rw-import-window" aria-hidden="true">
        {scene === 'preview' ? (
          <>
            <p className="rw-import-toolbar">Settings / Import / Reading</p>
            <div className="rw-import-panel">
              <div>
                <p className="rw-import-title">Import from Readwise</p>
                <p className="rw-import-muted">
                  3 highlights across 2 books are ready. Nothing is written until you confirm.
                </p>
              </div>
              <div>
                <p className="rw-import-group">What to bring in</p>
                <div className="rw-import-tiles">
                  {['Books', 'Articles'].map((label) => (
                    <div key={label} className="rw-import-tile">
                      <div className="rw-import-row">
                        <strong>{label}</strong>
                        <span className="rw-import-on">On</span>
                      </div>
                      <p>
                        <strong>1</strong> will import
                      </p>
                    </div>
                  ))}
                </div>
                <div className="rw-import-row rw-import-setting mt-2">
                  <strong>Saved Reader documents</strong>
                  <span className="rw-import-control">Off</span>
                </div>
              </div>
              <div>
                <p className="rw-import-group">Where notes go</p>
                <div className="rw-import-row rw-import-setting">
                  <strong>Folder</strong>
                  <span className="rw-import-control">/Readwise</span>
                </div>
                <div className="rw-import-row rw-import-setting">
                  <strong>Folder layout</strong>
                  <span className="rw-import-control rw-import-options">
                    <strong>By category</strong>
                    <span>One folder</span>
                  </span>
                </div>
              </div>
              <div className="rw-import-actions">
                <span>Import 2 books</span>
              </div>
            </div>
          </>
        ) : (
          <>
            <p className="rw-import-toolbar">MemryNote / Harbor Beta</p>
            <div className="rw-import-workspace">
              <div className="rw-import-tree">
                <p className="rw-import-group">Readwise</p>
                <p>
                  <Folder /> Books
                </p>
                <p className="rw-import-selected">
                  <BookOpen /> Queues at the Counter
                </p>
                <p>
                  <Folder /> Articles
                </p>
                <p className="rw-import-file">
                  <FileText /> Make the Pickup Time Easy to Spot
                </p>
              </div>
              <div className="rw-import-note">
                <p className="rw-import-muted">Readwise / Books</p>
                <p className="rw-import-title">Queues at the Counter</p>
                <dl className="rw-import-properties">
                  <dt>category</dt>
                  <dd>books</dd>
                  <dt>source</dt>
                  <dd>kindle</dd>
                </dl>
                <p className="rw-import-group">Highlights</p>
                <ul>
                  <li>
                    Put the pickup time where the eye lands first. (
                    <span className="rw-import-location">Page 10</span>, 2026-12-18)
                  </li>
                  <li>
                    Keep the order code close enough to check at a glance. (
                    <span className="rw-import-location">Page 20</span>, 2026-12-18)
                  </li>
                </ul>
              </div>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
