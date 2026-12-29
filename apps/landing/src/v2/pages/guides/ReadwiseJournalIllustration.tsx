import { BookOpen, ChevronDown, ChevronRight } from 'lucide-react'

const captions = {
  settings: {
    title: 'Example desktop settings',
    alt: "In Import from Readwise, List each day's highlights in the journal is on. The Sync group shows Frequency set to Daily and the Sync now button."
  },
  entry: {
    title: 'Example after a later sync',
    alt: "Maya's November 9, 2026 Journal entry has a Readwise section under her reading note. Its row links Shape Up and reads 2 highlights."
  }
}

export function ReadwiseJournalIllustration({ frame }: { frame: keyof typeof captions }) {
  const settings = frame === 'settings'
  const { title, alt } = captions[frame]

  return (
    <figure className="readwise-journal-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{title}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="readwise-journal-window" aria-hidden="true">
        <div className="readwise-journal-toolbar">
          {settings ? (
            <>
              Settings <ChevronRight /> Import
            </>
          ) : (
            <>
              Journal <ChevronRight /> November 2026
            </>
          )}
        </div>
        <div className="readwise-journal-content">
          {settings ? (
            <>
              <p className="readwise-journal-title">Import from Readwise</p>
              <div>
                <p className="readwise-journal-group">Journal</p>
                <div className="readwise-journal-card">
                  <div className="readwise-journal-row">
                    <div>
                      <strong>List each day&apos;s highlights in the journal</strong>
                      <p>
                        Adds a Readwise section to the day you highlighted, linking each book note.
                        New highlights only, no backfill.
                      </p>
                    </div>
                    <span className="readwise-journal-switch" />
                  </div>
                </div>
              </div>
              <div>
                <p className="readwise-journal-group">Sync</p>
                <div className="readwise-journal-card">
                  <div className="readwise-journal-row">
                    <div>
                      <strong>Frequency</strong>
                      <p>How often new highlights arrive.</p>
                    </div>
                    <span className="readwise-journal-control">
                      Daily <ChevronDown />
                    </span>
                  </div>
                  <div className="readwise-journal-row">
                    <div>
                      <strong>Sync now</strong>
                      <p>Check Readwise for new highlights.</p>
                    </div>
                    <span className="readwise-journal-control">Sync now</span>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <p className="readwise-journal-day">Monday</p>
                <p className="readwise-journal-title">November 9, 2026</p>
              </div>
              <p className="readwise-journal-prose">
                Two pencils, one lost on the way home. Halfway through{' '}
                <span className="readwise-journal-link">Notes on Shape Up</span> and thinking about
                how much time a project deserves.
              </p>
              <div className="readwise-journal-section">
                <p className="readwise-journal-band">
                  <BookOpen /> Readwise · today&apos;s highlights
                </p>
                <div className="readwise-journal-log">
                  <p>Readwise</p>
                  <ul>
                    <li>
                      <span className="readwise-journal-link">Shape Up</span>: 2 highlights
                    </li>
                  </ul>
                </div>
                <p className="readwise-journal-band">
                  <BookOpen /> End of Readwise
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </figure>
  )
}
