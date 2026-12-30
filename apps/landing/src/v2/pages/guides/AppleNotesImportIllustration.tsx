import { X } from 'lucide-react'

const frames = {
  selection: {
    caption: 'Only Receipts is selected',
    alt: 'In the Import from Apple Notes dialog, Harbor is partially selected, Receipts is checked, and Lisbon is unchecked. The Close icon is at the upper right, and Start import is available.'
  },
  note: {
    caption: 'The note reopened in MemryNote',
    alt: 'Oak Bakery counter proof under Apple Notes, Harbor, then Receipts includes a bold 10:30 pickup time and a table with the pickup time and order K47M.'
  }
}

export function AppleNotesImportIllustration({ frame }: { frame: keyof typeof frames }) {
  const { caption, alt } = frames[frame]

  return (
    <figure className="apple-notes-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="apple-notes-illustration-window" aria-hidden="true">
        <div className="apple-notes-illustration-chrome">
          {frame === 'selection'
            ? 'Settings → Import'
            : 'Collections → Apple Notes → Harbor → Receipts'}
        </div>
        {frame === 'selection' ? (
          <div className="apple-notes-illustration-dialog">
            <div className="apple-notes-illustration-title">
              <strong>Import from Apple Notes</strong>
              <X size={16} />
            </div>
            <p>Import from the Apple Notes database (NoteStore.sqlite, macOS)</p>
            <div className="apple-notes-illustration-bar">
              <span className="apple-notes-illustration-control">Select Apple Notes folder…</span>
              <span>1 file selected</span>
            </div>
            <div className="apple-notes-illustration-bar apple-notes-illustration-count">
              <span>1 folder selected</span>
              <strong>Select all</strong>
            </div>
            <div className="apple-notes-illustration-tree">
              <div>
                <b>−</b> Harbor <small>1 (2)</small>
              </div>
              <div className="apple-notes-illustration-picked">
                <b>✓</b> Receipts <small>1</small>
              </div>
              <div>
                <b /> Lisbon <small>2</small>
              </div>
            </div>
            <div className="apple-notes-illustration-actions">
              <span className="apple-notes-illustration-control">Start import</span>
            </div>
          </div>
        ) : (
          <div className="apple-notes-illustration-note">
            <strong>Oak Bakery counter proof</strong>
            <p>
              Keep <b>10:30 pickup</b> above the order code so Jo can read it from the collection
              counter.
            </p>
            <table>
              <thead>
                <tr>
                  <th scope="col">Receipt line</th>
                  <th scope="col">Proof copy</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Pickup</td>
                  <td>10:30</td>
                </tr>
                <tr>
                  <td>Order</td>
                  <td>K47M</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </figure>
  )
}
