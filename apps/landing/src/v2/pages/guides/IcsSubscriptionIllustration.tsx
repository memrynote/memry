import { AlignLeft, CalendarDays, ChevronDown, ChevronRight, X } from 'lucide-react'

const frames = {
  link: {
    caption: 'Nonworking example URL',
    alt: 'In Calendar settings, the Subscribed calendars section shows a nonworking example in Calendar link, next to Subscribe. Where do I find the link? is below the field.'
  },
  event: {
    caption: 'Separate example of a subscribed event',
    alt: 'The read-only card for Night Bus low-end check shows December 22 from 3:30 to 4:00 PM, under Subscribed calendar · Night Bus Sessions.'
  }
}

export function IcsSubscriptionIllustration({ frame }: { frame: keyof typeof frames }) {
  const enteringLink = frame === 'link'
  const { caption, alt } = frames[frame]

  return (
    <figure className="ics-subscription-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="ics-subscription-window" aria-hidden="true">
        <div className="ics-subscription-toolbar">
          {enteringLink ? (
            <>
              Settings <ChevronRight /> Calendar
            </>
          ) : (
            <>
              Calendar <ChevronRight /> December 2026
            </>
          )}
        </div>
        <div className="ics-subscription-content">
          {enteringLink ? (
            <>
              <p className="ics-subscription-group">Connected calendars</p>
              <div className="ics-subscription-panel">
                <div className="ics-subscription-heading">
                  <span className="ics-subscription-tile">ics</span>
                  <div>
                    <strong>Subscribed calendars</strong>
                    <p className="ics-subscription-soft">No subscriptions · Read-only</p>
                  </div>
                  <ChevronDown />
                </div>
                <div className="ics-subscription-body">
                  <p className="ics-subscription-soft">
                    Add a read-only calendar by its shared link (ICS or webcal), such as a Proton,
                    iCloud, Outlook, or Fastmail calendar. It is checked for changes about once an
                    hour.
                  </p>
                  <div className="ics-subscription-field-row">
                    <code className="ics-subscription-url">
                      https://example.invalid
                      <wbr />
                      /night-bus.ics
                    </code>
                    <span className="ics-subscription-control">Subscribe</span>
                  </div>
                  <p className="ics-subscription-line ics-subscription-soft">
                    <ChevronRight /> Where do I find the link?
                  </p>
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <p className="ics-subscription-group">Tuesday · December 22, 2026</p>
                <div className="ics-subscription-event">
                  <span>3:30 PM</span>
                  <strong>Night Bus low-end check</strong>
                </div>
              </div>
              <div className="ics-subscription-panel ics-subscription-card">
                <div className="ics-subscription-card-head">
                  <div className="ics-subscription-line ics-subscription-soft">
                    <span className="ics-subscription-dot" />
                    <span>Subscribed calendar · Night Bus Sessions</span>
                    <X />
                  </div>
                  <strong>Night Bus low-end check</strong>
                  <p className="ics-subscription-soft">Tue, Dec 22, 3:30–4:00 PM</p>
                </div>
                <div className="ics-subscription-line ics-subscription-card-row">
                  <CalendarDays /> Night Bus Sessions
                </div>
                <div className="ics-subscription-line ics-subscription-card-row">
                  <AlignLeft />
                  <span>
                    Check the low end on the cheap earbuds before sending June the full mix and
                    clean instrumental.
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </figure>
  )
}
