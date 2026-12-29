import { CloudRain, Search } from 'lucide-react'

const note = 'Sintra in the rain'
const fallback =
  'If the trees are dripping: walk into town, buy the palace ticket at the door and leave the high paths alone.'

const descriptions = {
  search: 'The plain query “bad weather plan” shows Sintra in the rain under Notes, in Lisbon.',
  note: 'The opened note, Sintra in the rain, explains how to stay in town and skip the high paths.'
}

export function SearchByMeaningIllustration({ frame }: { frame: keyof typeof descriptions }) {
  return (
    <figure className="meaning-illustration" data-meaning-frame={frame}>
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{descriptions[frame]}</span>
      </figcaption>
      <div className="meaning-window" aria-hidden="true">
        {frame === 'search' ? (
          <>
            <div className="meaning-query">
              <Search /> bad weather plan
            </div>
            <div className="meaning-columns">
              <div className="meaning-list">
                <p className="meaning-meta">Notes</p>
                <div className="meaning-result">
                  <CloudRain />
                  <strong>{note}</strong>
                  <span className="meaning-meta">Lisbon</span>
                </div>
              </div>
              <div className="meaning-preview">
                <strong>{note}</strong>
                <p>{fallback}</p>
              </div>
            </div>
            <div className="meaning-bar">
              <kbd>↵</kbd> Open note
            </div>
          </>
        ) : (
          <>
            <div className="meaning-bar">
              Lisbon <span>/</span> {note}
            </div>
            <div className="meaning-document">
              <div className="meaning-note-title">
                <CloudRain /> {note}
              </div>
              <p>
                <strong>Sam’s folded map</strong>
              </p>
              <p>Take the first train after breakfast. Sit on the left going out.</p>
              <p className="meaning-fallback">{fallback}</p>
              <p>There’s a covered table by the fountain for lunch.</p>
            </div>
          </>
        )}
      </div>
    </figure>
  )
}
