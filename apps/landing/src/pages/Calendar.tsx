import { Link } from 'react-router'
import { PageHead } from '@/components/shared/PageHead'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { V2DownloadSplitButton } from '@/v2/components/V2DownloadSplitButton'
import {
  V2ArrowRightIcon,
  V2EyebrowBadge,
  V2PageHero,
  V2ShowcaseFrame,
  V2TwoColFaq,
  V2WorksWithStrip
} from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { CalendarBentoSections } from '@/v2/pages/calendar/CalendarBentoSections'
import { CALENDAR_FAQ, CALENDAR_WORKS_WITH } from '@/v2/pages/calendar/calendar-data'

function CalendarBadgeIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </svg>
  )
}

export function CalendarFeaturePage() {
  return (
    <>
      <PageHead page="calendar" faqs={CALENDAR_FAQ} />
      <V2PageShell contentId="v2-calendar-content">
        {({ theme }) => (
          <>
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<CalendarBadgeIcon />}>
                  Calendar
                </V2EyebrowBadge>
              }
              line1="All your calendars,"
              line2="next to your tasks."
              subtitle="Google syncs both ways, CalDAV covers iCloud and Fastmail, and any ICS link or the calendars on your Mac can join. Drag a task onto a day to plan it."
              actions={
                <>
                  <V2DownloadSplitButton location="v2-calendar-hero" />
                  <Link to="/features" className="v2-btn v2-btn-ghost">
                    <span>All features</span>
                    <V2ArrowRightIcon />
                  </Link>
                </>
              }
            >
              <V2ShowcaseFrame
                theme={theme}
                lightSrc="/hero-v2/light/calendar.webp"
                darkSrc="/hero-v2/dark/calendar.webp"
                alt="memrynote calendar showing the weekly grid, synced calendars, and scheduled tasks"
                caption="Calendar — weekly schedule with tasks and synced calendars"
                companion={{
                  kind: 'iphone',
                  lightSrc: '/hero-v2/iphone/light/home.webp',
                  darkSrc: '/hero-v2/iphone/dark/home.webp',
                  alt: 'memrynote on iPhone showing today’s agenda and calendar items',
                  side: 'end'
                }}
              />
            </V2PageHero>

            <CalendarBentoSections />

            <V2WorksWithStrip
              heading="Works with"
              headingMuted="the rest."
              items={CALENDAR_WORKS_WITH}
            />

            <V2TwoColFaq
              id="calendar-faq"
              eyebrow="FAQ"
              title="Calendar, answered."
              subtitle="Something else? Email hey@memrynote.com."
              items={CALENDAR_FAQ}
            />

            <V2FinalCta location="v2-calendar-closing" secondaryAction="pricing" />
          </>
        )}
      </V2PageShell>
    </>
  )
}
