import { FileText, LayoutGrid, Plus } from 'lucide-react'

const stages = [
  { value: 'Draft', note: 'Receipt copy' },
  { value: 'Prototype', note: 'Payment states' },
  { value: 'In review', note: 'Checkout review' },
  { value: 'Ready', note: 'Harbor field guide' },
  { value: 'Read', note: null }
]

const frames = {
  picker: {
    caption: 'Choose a property on the canvas',
    alt: 'The Lay out by property picker is open on the Harbor Beta canvas. Stage is listed with five values.'
  },
  result: {
    caption: 'Read the new sections',
    alt: 'To the right of the original board, Receipt copy is in Stage: Draft, Payment states in Stage: Prototype, Checkout review in Stage: In review, and Harbor field guide in Stage: Ready. Stage: Read is empty. Counter interviews has no Stage value and remains in the original area.'
  }
}

export function ArrangeCardsIllustration({ frame }: { frame: keyof typeof frames }) {
  const { caption, alt } = frames[frame]

  return (
    <figure className="arrange-cards-figure">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="arrange-cards-board" aria-hidden="true">
        <div className="arrange-cards-titlebar">Canvas / Harbor Beta</div>
        {frame === 'picker' ? (
          <div className="arrange-cards-before">
            <div className="arrange-cards-notes">
              {stages.map(({ note }) =>
                note ? (
                  <div key={note}>
                    <FileText /> {note}
                  </div>
                ) : null
              )}
            </div>
            <div className="arrange-cards-picker">
              <div>
                <strong>Lay out by property</strong>
                <span>
                  Creates a section per value and sorts the notes on this board into them.
                </span>
              </div>
              <div>Search select, multi-select and status properties…</div>
              <div>
                <strong>
                  <LayoutGrid /> Stage
                </strong>
                <span>5 values</span>
              </div>
            </div>
            <div className="arrange-cards-actions">
              <span>
                <Plus /> Add card
              </span>
              <span>
                <LayoutGrid /> Lay out by property
              </span>
            </div>
          </div>
        ) : (
          <div className="arrange-cards-after">
            <div className="arrange-cards-origin">
              <strong>Original area</strong>
              <div className="arrange-cards-note">
                <FileText /> Counter interviews
              </div>
            </div>
            <div className="arrange-cards-sorted">
              <strong>New sections</strong>
              <div className="arrange-cards-frames">
                {stages.map(({ value, note }) => (
                  <div key={value} className="arrange-cards-frame">
                    <strong>Stage: {value}</strong>
                    {note ? <div className="arrange-cards-note">{note}</div> : <span>Empty</span>}
                  </div>
                ))}
              </div>
            </div>
            <strong className="arrange-cards-toast">Created 5 sections for Stage</strong>
          </div>
        )}
      </div>
    </figure>
  )
}
