import { Helmet } from 'react-helmet-async'
import { Tablet } from 'lucide-react'
import { TestflightInviteForm } from '@/v2/components/TestflightInviteForm'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import {
  TabletBentoSections,
  TabletHeroShowcase,
  TabletPlatformLinks
} from '@/v2/pages/tablet/TabletBentoSections'
import { TABLET_DONE_MESSAGE } from '@/v2/pages/tablet/tablet-data'

/**
 * Invite page for the iPad TestFlight beta (with Google Play marked as Soon).
 * Unlisted (noindex, not in PAGE_META or the sitemap), mirroring /ios-beta.
 */
export function TabletPage() {
  return (
    <>
      <Helmet>
        <title>iPad &amp; Tablet beta — memrynote</title>
        <meta
          name="description"
          content="Get an invite to the memrynote iPad beta on TestFlight. Google Play for Android tablets is coming soon."
        />
        <meta name="robots" content="noindex" />
      </Helmet>

      <V2PageShell contentId="v2-tablet-content">
        {({ theme }) => (
          <>
            <V2PageHero
              badge={
                <V2EyebrowBadge
                  tone="warm"
                  icon={<Tablet className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />}
                >
                  iPad beta on TestFlight
                </V2EyebrowBadge>
              }
              line1="memrynote for iPad."
              line2="Room to think."
              subtitle="Sidebar, tags and your full Markdown note side by side. The iPad beta runs on TestFlight alongside iPhone. Leave your email for an invite."
              actions={
                <div className="flex w-full flex-col items-center gap-3.5">
                  <TestflightInviteForm
                    inputId="tablet-beta-email"
                    analyticsTarget="tablet"
                    doneMessages={TABLET_DONE_MESSAGE}
                  />
                  <TabletPlatformLinks />
                </div>
              }
              microcopy="Needs iPadOS 26 or later and the TestFlight app. Android tablets on Google Play coming soon."
            >
              <TabletHeroShowcase theme={theme} />
            </V2PageHero>

            <TabletBentoSections />
          </>
        )}
      </V2PageShell>
    </>
  )
}
