import './keyboard-hints-illustration.css'

const tabs = [
  { name: 'Lisbon by tram', code: 'LI' },
  { name: 'Lisbon Itinerary', code: 'LS' }
] as const

export function KeyboardHintsIllustration({ hintsVisible }: { hintsVisible: boolean }) {
  const currentTab = tabs[hintsVisible ? 0 : 1]

  return (
    <figure className="keyboard-hints-illustration">
      <figcaption>
        <strong>{hintsVisible ? 'Read the badges' : 'Switch to the itinerary'}</strong>
        <span>Illustration · synthetic data</span>
        <span className="sr-only">
          {hintsVisible
            ? 'Example badges LI and LS mark the two Lisbon tabs. Lisbon by tram is active and the HINT indicator is visible.'
            : 'Lisbon Itinerary is the active tab, showing the plan to meet by the clock at Rossio. The hint badges are gone.'}
        </span>
      </figcaption>
      <div className="keyboard-hints-window" aria-hidden="true">
        <div className="keyboard-hints-tabs">
          {tabs.map((tab) => (
            <div key={tab.code} className="keyboard-hints-tab" data-active={tab === currentTab}>
              {hintsVisible && <kbd>{tab.code}</kbd>}
              {tab.name}
            </div>
          ))}
        </div>
        <div className="keyboard-hints-note">
          <div className="keyboard-hints-crumb">Lisbon</div>
          <div className="keyboard-hints-title">{currentTab.name}</div>
          {hintsVisible ? (
            <>
              <strong>First light in Alfama</strong>
              <div>A yellow tram turns the corner and the city is wide awake.</div>
            </>
          ) : (
            <>
              <strong>Day two · train from Rossio</strong>
              <div>Meet by the clock before taking the train to Sintra.</div>
            </>
          )}
        </div>
        <div className="keyboard-hints-status">{hintsVisible && <kbd>HINT</kbd>}</div>
      </div>
    </figure>
  )
}
