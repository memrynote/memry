import { Check, ChevronRight } from 'lucide-react'

const captions = {
  selection: {
    title: 'Choose calendars after discovery (nonworking server example)',
    alt: 'The CalDAV settings show a nonworking server address and masked example credentials. Under Calendars to show, Harbor Beta is checked and Studio holds is unchecked. The next action is Connect.'
  },
  event: {
    title: 'See an event from the selected calendar',
    alt: 'The December 18 Day view shows Oak Bakery counter trial at 10:30 AM. The Harbor Beta calendar is checked in the CalDAV calendars group.'
  }
}

export function CaldavAccountIllustration({ frame }: { frame: keyof typeof captions }) {
  const choosing = frame === 'selection'
  const { title, alt } = captions[frame]

  return (
    <figure className="caldav-account-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{title}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="caldav-account-window" aria-hidden="true">
        <div className="caldav-account-toolbar">
          {choosing ? (
            <>
              Settings <ChevronRight /> Calendar
            </>
          ) : (
            <>
              Calendar <ChevronRight /> Day
            </>
          )}
        </div>
        {choosing ? (
          <div className="caldav-account-settings">
            <div className="caldav-account-heading">
              <strong>Connected calendars</strong>
              <span className="caldav-account-control">Add calendar</span>
            </div>
            <div className="caldav-account-panel">
              <div className="caldav-account-heading">
                <strong>CalDAV</strong>
                <span className="caldav-account-soft">Not Connected</span>
              </div>
              <dl className="caldav-account-fields">
                <dt>Service</dt>
                <dd>Other CalDAV server</dd>
                <dt>Server address</dt>
                <dd>
                  <code>https://dav.invalid</code>
                </dd>
                <dt>Username</dt>
                <dd>••••••••</dd>
                <dt>App password</dt>
                <dd>••••••••</dd>
              </dl>
              <p className="caldav-account-soft">Calendars to show</p>
              <div className="caldav-account-check">
                <Check /> Harbor Beta
              </div>
              <div className="caldav-account-check">
                <span /> Studio holds
              </div>
              <div className="caldav-account-actions">
                <span className="caldav-account-control caldav-account-accent">Connect</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="caldav-account-day">
            <div>
              <strong className="caldav-account-date">Friday, December 18</strong>
              <div className="caldav-account-hour">
                <span>9:00 AM</span>
                <span>Review receipt copy</span>
              </div>
              <div className="caldav-account-hour caldav-account-hour-external">
                <span>10:30 AM</span>
                <strong>Oak Bakery counter trial</strong>
              </div>
              <div className="caldav-account-hour">
                <span>12:00 PM</span>
                <span>Write up counter notes</span>
              </div>
            </div>
            <div className="caldav-account-sources">
              <strong>Filter calendars</strong>
              <p className="caldav-account-soft">CalDAV calendars</p>
              <div className="caldav-account-check">
                <Check /> Harbor Beta
              </div>
            </div>
          </div>
        )}
      </div>
    </figure>
  )
}
