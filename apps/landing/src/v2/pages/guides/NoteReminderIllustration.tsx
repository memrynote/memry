import {
  AlarmClock,
  Bell,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Folder,
  ListChecks,
  Pencil,
  Trash2
} from 'lucide-react'

const time = 'Jan 5, 2027 at 10:30 AM'
const message = 'Ask Nina to check the two-pass order.'
const days = [
  ...[28, 29, 30, 31].map((day) => ({ day, month: 'december' })),
  ...Array.from({ length: 31 }, (_, index) => ({ day: index + 1, month: 'january' }))
]
const presets = [
  ['Later Today', 'In 4 hours'],
  ['Tomorrow', 'Tomorrow at 9:00 AM'],
  ['Next Week', 'Monday at 9:00 AM'],
  ['In 1 Month', 'Same day next month']
]

function CustomPicker() {
  return (
    <>
      <div className="note-reminder-picker-body">
        <div className="note-reminder-line note-reminder-muted">
          <ChevronLeft /> Back to presets
        </div>
        <div className="note-reminder-month">
          <div className="note-reminder-spread">
            <ChevronLeft />
            <strong>January 2027</strong>
            <ChevronRight />
          </div>
          <div className="note-reminder-days">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
              <span className="note-reminder-muted" key={day}>
                {day}
              </span>
            ))}
            {days.map(({ day, month }) => (
              <span
                key={`${month}-${day}`}
                className={month === 'december' ? 'note-reminder-muted' : undefined}
                data-selected={day === 5 ? '' : undefined}
              >
                {day}
              </span>
            ))}
          </div>
        </div>
        <div className="note-reminder-line">
          <strong>Time</strong>
          <span className="note-reminder-field">10:30 AM</span>
        </div>
        <div>
          <strong>Note (optional)</strong>
          <p className="note-reminder-field">{message}</p>
        </div>
      </div>
      <div className="note-reminder-picker-foot">
        <p className="note-reminder-muted">{time}</p>
        <strong>Set reminder</strong>
      </div>
    </>
  )
}

function SavedPicker() {
  return (
    <div className="note-reminder-picker-body">
      <p className="note-reminder-kicker">Remind me</p>
      {presets.map(([title, detail]) => (
        <div key={title} className="note-reminder-spread">
          <span>{title}</span>
          <span className="note-reminder-muted">{detail}</span>
        </div>
      ))}
      <div className="note-reminder-rule">
        <strong>Pick date &amp; time</strong>
      </div>
      <p className="note-reminder-field note-reminder-muted">Add a note (optional)</p>
      <div className="note-reminder-rule">
        <p className="note-reminder-kicker">SET (1)</p>
        <div className="note-reminder-saved">
          <Bell />
          <div>
            <strong>{time}</strong>
            <p className="note-reminder-muted">{message}</p>
          </div>
          <Pencil />
          <Trash2 />
        </div>
      </div>
    </div>
  )
}

export function NoteReminderIllustration({ frame }: { frame: 'custom' | 'saved' }) {
  const saved = frame === 'saved'
  const alt = saved
    ? `In Checkout review, the toolbar alarm clock is amber. The reopened picker lists ${time} under SET (1), with Edit reminder and Delete reminder controls. The message is “${message}”`
    : `The alarm clock opens the custom reminder picker on Checkout review. January 5, 2027 is selected and Time is 10:30 AM. The footer shows Set reminder. Note (optional) contains “${message}”`

  return (
    <figure className="note-reminder-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{saved ? 'Example saved schedule' : 'Example custom date and time'}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="note-reminder-window" aria-hidden="true">
        <div className="note-reminder-spread note-reminder-toolbar">
          <div className="note-reminder-line">
            <span className="note-reminder-muted">Harbor</span>
            <ChevronRight />
            <b>Checkout review</b>
          </div>
          <span className="note-reminder-clock" data-saved={saved ? '' : undefined}>
            <AlarmClock />
          </span>
        </div>
        <div className="note-reminder-workspace">
          <div className="note-reminder-note">
            <div className="note-reminder-rail">
              <p className="note-reminder-kicker">Collections</p>
              <p className="note-reminder-line">
                <Folder /> Harbor
              </p>
              <p className="note-reminder-line note-reminder-chosen">
                <ClipboardCheck /> Checkout review
              </p>
              <p className="note-reminder-line">
                <ListChecks /> Payment states
              </p>
            </div>
            <div className="note-reminder-excerpt">
              <b>North Pier Ferry</b>
              <p>
                Check the slow-connection receipt against <span>Payment states</span>.
              </p>
            </div>
          </div>
          <div className="note-reminder-picker">{saved ? <SavedPicker /> : <CustomPicker />}</div>
        </div>
      </div>
    </figure>
  )
}
