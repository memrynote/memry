import { ArrowDown, ArrowRight, FileText, Folder, Image } from 'lucide-react'

const sourceRows = [
  { name: 'Studio North handoff/', Icon: Folder, depth: 0 },
  { name: 'Notes/', Icon: Folder, depth: 1 },
  { name: 'Winter issue.md', Icon: FileText, depth: 2 },
  { name: 'East Quay Library.markdown', Icon: FileText, depth: 2 },
  { name: 'Images/', Icon: Folder, depth: 1 },
  { name: 'red-proof.png', Icon: Image, depth: 2 }
]

export function MarkdownImportSource() {
  return (
    <figure className="markdown-import-art">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>Choose the shared parent</span>
        <span className="sr-only">
          The example selects Studio North handoff, which contains the sibling Notes and Images
          folders. The Import from Markdown dialog shows both file and folder choices.
        </span>
      </figcaption>
      <div className="markdown-import-panel markdown-import-source" aria-hidden="true">
        <div className="markdown-import-picker">
          <p className="markdown-import-kicker">Settings / Import</p>
          <p className="markdown-import-title">Import from Markdown</p>
          <p>Import .md files or a folder (frontmatter, tags, attachments)</p>
          <div className="markdown-import-actions">
            <span>Choose file…</span>
            <strong>Choose folder…</strong>
          </div>
          <p className="markdown-import-footer">
            <span>1 file selected</span>
            <strong>Start import</strong>
          </p>
        </div>
        <div className="markdown-import-tree">
          <p className="markdown-import-kicker">Source selection</p>
          <ul>
            {sourceRows.map(({ name, Icon, depth }) => (
              <li key={name} data-depth={depth}>
                <Icon />
                <code>{name}</code>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </figure>
  )
}

export function MarkdownImportDestinations() {
  return (
    <figure className="markdown-import-art">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>Expected destinations, not an import result</span>
        <span className="sr-only">
          Winter issue appears under Markdown/Notes. Its shared PNG becomes an attachment. The
          wikilink and the relative Markdown note link stay unchanged.
        </span>
      </figcaption>
      <dl className="markdown-import-panel markdown-import-map" aria-hidden="true">
        <div>
          <dt>
            <code>Notes/Winter issue.md</code>
          </dt>
          <dd>
            <ArrowRight className="markdown-import-across" />
            <ArrowDown className="markdown-import-down" />
            <span>
              <strong>Markdown / Notes</strong>Winter issue · print, half-page
            </span>
          </dd>
        </div>
        <div>
          <dt>
            <code>../Images/red-proof.png</code>
          </dt>
          <dd>
            <ArrowRight className="markdown-import-across" />
            <ArrowDown className="markdown-import-down" />
            <span>
              <strong>Note attachment</strong>
              <span className="markdown-import-proof">
                <img
                  src="/guides/import-from-markdown/red-proof.png"
                  alt=""
                  width="360"
                  height="242"
                />
                Copied image, rewritten reference
              </span>
            </span>
          </dd>
        </div>
        <div>
          <dt>
            <code>[[East Quay Library]]</code>
            <code>East Quay Library.markdown</code>
          </dt>
          <dd>
            <ArrowRight className="markdown-import-across" />
            <ArrowDown className="markdown-import-down" />
            <span>
              <strong>Note links</strong>Kept as written, not remapped
            </span>
          </dd>
        </div>
      </dl>
    </figure>
  )
}
