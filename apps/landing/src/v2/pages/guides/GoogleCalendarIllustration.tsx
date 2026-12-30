import { Check, ChevronDown, ChevronRight, Plus } from 'lucide-react'

const calendars = [
  { title: 'Maya', status: 'Synced', selected: true },
  { title: 'Studio North', status: 'Synced', selected: true },
  { title: 'Holidays', status: 'Idle', selected: false }
]

export function GoogleCalendarIllustration({ frame }: { frame: 'disconnected' | 'connected' }) {
  const connected = frame === 'connected'
  const alt = connected
    ? 'An example Connected Google Calendar row. Maya and Studio North are checked; Holidays is unchecked. Show memrynote events in Google Calendar is off.'
    : 'In Calendar settings under Connected calendars, Google Calendar says Not Connected. The Connect button starts the browser approval flow.'

  return (
    <figure className="google-calendar-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>
          {connected ? 'Example after approval, with inbound-only sync' : 'Before browser approval'}
        </span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="google-calendar-window" aria-hidden="true">
        <div className="google-calendar-toolbar">
          Settings <ChevronRight /> Calendar
        </div>
        <div className="google-calendar-content">
          <div className="google-calendar-spread">
            <span className="google-calendar-group">Connected calendars</span>
            <span className="google-calendar-control">
              <Plus /> Add calendar
            </span>
          </div>
          <div className="google-calendar-panel">
            <div className="google-calendar-provider">
              <span className="google-calendar-tile">G</span>
              <div>
                <strong>Google Calendar</strong>
                <p className="google-calendar-status" data-connected={connected ? '' : undefined}>
                  <span className="google-calendar-dot" />{' '}
                  {connected ? 'Connected' : 'Not Connected'}
                </p>
                {!connected && (
                  <p className="google-calendar-subtitle">
                    Two-way sync for memrynote events and imported Google calendars.
                  </p>
                )}
              </div>
              {connected ? (
                <span className="google-calendar-count">
                  2 of 3 calendars <ChevronDown />
                </span>
              ) : (
                <span className="google-calendar-control google-calendar-connect">Connect</span>
              )}
            </div>
            {connected && (
              <>
                <div className="google-calendar-account">
                  <div className="google-calendar-spread">
                    <strong>maya@example.invalid</strong>
                    <span className="google-calendar-control">Disconnect</span>
                  </div>
                  <div className="google-calendar-list">
                    {calendars.map(({ title, status, selected }) => (
                      <div className="google-calendar-source" key={title}>
                        <span
                          className="google-calendar-check"
                          data-selected={selected ? '' : undefined}
                        >
                          {selected && <Check />}
                        </span>
                        <span>{title}</span>
                        <span className="google-calendar-detail">{status}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="google-calendar-direction">
                  <div>
                    <strong>Show memrynote events in Google Calendar</strong>
                    <p className="google-calendar-subtitle">
                      Turn off for one-way sync — you&apos;ll still see your Google events in
                      memrynote, but memrynote events won&apos;t appear in Google.
                    </p>
                  </div>
                  <span className="google-calendar-switch" />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </figure>
  )
}
