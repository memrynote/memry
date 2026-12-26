import { Helmet } from 'react-helmet-async'
import { TestflightInviteForm } from '@/v2/components/TestflightInviteForm'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import {
  IosBetaBentoSections,
  IosBetaPhonesShowcase
} from '@/v2/pages/ios-beta/IosBetaBentoSections'
import { DONE_MESSAGE } from '@/v2/pages/ios-beta/ios-beta-data'

function PhoneBadgeIcon() {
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
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M12 18h.01" />
    </svg>
  )
}

/**
 * Invite form for the iPhone TestFlight beta. Unlisted (noindex, not in PAGE_META or the
 * sitemap): visitors arrive from /download, the phone hero, and the beta email. Through
 * /api/subscribe the address joins the external TestFlight group, so Apple sends the invite,
 * and the Resend "iOS beta" segment.
 */
export function IosBetaPage() {
  return (
    <>
      <Helmet>
        <title>iPhone beta — memrynote</title>
        <meta
          name="description"
          content="Get an invite to the memrynote iPhone beta on TestFlight."
        />
        <meta name="robots" content="noindex" />
      </Helmet>

      <V2PageShell contentId="v2-ios-beta-content">
        {({ theme }) => (
          <>
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<PhoneBadgeIcon />}>
                  iPhone beta on TestFlight
                </V2EyebrowBadge>
              }
              line1="memrynote for iPhone."
              line2="Try the beta."
              subtitle="The iPhone beta is open on TestFlight. Leave the email you want the invite sent to, and Apple emails the TestFlight invite to that address."
              actions={
                <div className="flex w-full justify-center">
                  <TestflightInviteForm
                    inputId="ios-beta-email"
                    analyticsTarget="ios-beta"
                    doneMessages={DONE_MESSAGE}
                  />
                </div>
              }
              microcopy="Needs iOS 26 or later and the TestFlight app."
            >
              <IosBetaPhonesShowcase theme={theme} />
            </V2PageHero>

            <IosBetaBentoSections />
          </>
        )}
      </V2PageShell>
    </>
  )
}
