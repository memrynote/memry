import './noteplan-import-illustration.css'

export function NotePlanFolderIllustration() {
  return (
    <figure className="noteplan-import-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>Choose the folder that holds all three areas</span>
      </figcaption>
      <div className="noteplan-import-grid">
        <div className="noteplan-import-panel">
          <strong>Lisbon NotePlan folder</strong>
          <ul className="noteplan-import-files" aria-label="Synthetic source files">
            <li>
              <code>Calendar/20261227.txt</code>
            </li>
            <li>
              <code>Calendar/2026-W52.txt</code>
            </li>
            <li>
              <code>Notes/Trips/lisbon.txt</code>
            </li>
            <li>
              <code>@Archive/ridge.txt</code>
            </li>
          </ul>
        </div>
        <div className="noteplan-import-panel">
          <span className="noteplan-import-context">Settings / Import</span>
          <strong>Import from NotePlan</strong>
          <span className="noteplan-import-choice">Choose folder…</span>
          <span className="noteplan-import-context">1 file selected</span>
          <span className="noteplan-import-start">Start import</span>
        </div>
      </div>
    </figure>
  )
}

export function NotePlanDestinationsIllustration() {
  return (
    <figure className="noteplan-import-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>Expected destinations, not an import result</span>
      </figcaption>
      <div className="noteplan-import-grid">
        <div className="noteplan-import-panel">
          <span className="noteplan-import-context">Journal · December 27, 2026</span>
          <strong>First morning in Alfama</strong>
          <span>Pack the spare lens cloth stays a checkbox.</span>
        </div>
        <div className="noteplan-import-panel">
          <span className="noteplan-import-context">Notes · NotePlan</span>
          <ul className="noteplan-import-files">
            <li>
              <strong>Trips</strong> · Lisbon Itinerary
            </li>
            <li>
              <strong>Calendar</strong> · Lisbon week plan
            </li>
            <li>
              <strong>Archive</strong> · Ridge route draft
            </li>
          </ul>
        </div>
        <div className="noteplan-import-panel noteplan-import-tasks">
          <span className="noteplan-import-context">Tasks · Inbox project</span>
          <ul className="noteplan-import-files">
            <li>
              <strong>Open</strong> · Check the Rossio departure board · due Dec 28
            </li>
            <li>
              <strong>Completed</strong> · Mark the uphill route · Dec 27
            </li>
            <li>
              <strong>Archived</strong> · Take the exposed ridge loop
            </li>
          </ul>
        </div>
      </div>
    </figure>
  )
}
