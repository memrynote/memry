import { Check, ChevronDown, ChevronRight, Laptop } from 'lucide-react'
import './mac-calendar-illustration.css'

const frames = {
  access: {
    caption: 'Before granting access',
    alt: 'Calendar settings shows the expanded This Mac row with Not Connected, Read-only, and an Allow calendar access button.'
  },
  day: {
    caption: 'An event from Studio North in Day view',
    alt: 'On December 20, Brand workshop with Lea appears at 11 AM. Studio North is checked in Filter calendars.'
  }
}

export function MacCalendarIllustration({ frame }: { frame: keyof typeof frames }) {
  const showingAccess = frame === 'access'
  const { caption, alt } = frames[frame]

  return (
    <figure className="mac-calendar-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="mac-calendar-window" aria-hidden="true">
        <div className="mac-calendar-toolbar">
          {showingAccess ? (
            <>
              Settings <ChevronRight /> Calendar
            </>
          ) : (
            <>
              Calendar <ChevronRight /> Day
            </>
          )}
        </div>
        {showingAccess ? (
          <div className="mac-calendar-settings">
            <div className="mac-calendar-settings-heading">
              <strong>Connected calendars</strong>
              <span className="mac-calendar-control">Add calendar</span>
            </div>
            <div className="mac-calendar-provider">
              <div className="mac-calendar-provider-heading">
                <Laptop />
                <div>
                  <strong>This Mac</strong>
                  <div className="mac-calendar-soft">Not Connected · Read-only</div>
                </div>
                <ChevronDown />
              </div>
              <div className="mac-calendar-provider-body">
                <div>Show calendars already on this Mac without signing in again.</div>
                <span className="mac-calendar-control mac-calendar-access">
                  Allow calendar access
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="mac-calendar-day">
            <div>
              <div className="mac-calendar-date">Sunday, December 20</div>
              <div className="mac-calendar-hour">
                <time dateTime="10:00">10:00 AM</time>
                <span>Print the homepage crop</span>
              </div>
              <div className="mac-calendar-hour">
                <time dateTime="11:00">11:00 AM</time>
                <strong className="mac-calendar-event">Brand workshop with Lea</strong>
              </div>
              <div className="mac-calendar-hour">
                <time dateTime="13:00">1:00 PM</time>
                <span>Send marked sheet to Jonas</span>
              </div>
            </div>
            <div className="mac-calendar-filter">
              <strong>Filter calendars</strong>
              <span className="mac-calendar-selected">
                <Check /> Studio North
              </span>
            </div>
          </div>
        )}
      </div>
    </figure>
  )
}
