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
import { INBOX_FAQ, INBOX_WORKS_WITH } from '@/v2/pages/inbox/inbox-data'
import { InboxCaptureBento } from '@/v2/pages/inbox/InboxCaptureBento'
import { InboxEmptyChapter, InboxFilingChapter } from '@/v2/pages/inbox/InboxFilingAndEmpty'

function InboxBadgeIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function InboxFeaturePage() {
  return (
    <>
      <PageHead page="inbox" faqs={INBOX_FAQ} />
      <V2PageShell contentId="v2-inbox-content">
        {({ theme }) => (
          <main className="flex w-full flex-col">
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<InboxBadgeIcon />}>
                  Inbox
                </V2EyebrowBadge>
              }
              line1="Capture first."
              line2="Organize later."
              subtitle="Links, voice memos, images, PDFs and web clips land in one list. Press ⌘⇧Space from any app to catch a thought, then file each item with one key."
              actions={
                <>
                  <V2DownloadSplitButton location="inbox-hero" />
                  <Link to="/features" className="v2-btn v2-btn-ghost">
                    <span>All features</span>
                    <V2ArrowRightIcon />
                  </Link>
                </>
              }
            >
              <V2ShowcaseFrame
                theme={theme}
                lightSrc="/hero-v2/light/inbox.webp"
                darkSrc="/hero-v2/dark/inbox.webp"
                alt="MemryNote Inbox with voice memos, links, images, PDFs, and an open audio waveform player with local transcription"
                companion={{
                  kind: 'iphone',
                  side: 'end',
                  lightSrc: '/hero-v2/iphone/light/inbox.webp',
                  darkSrc: '/hero-v2/iphone/dark/inbox.webp',
                  alt: 'MemryNote iPhone Inbox showing voice memos, links, clips, and PDFs ready to file'
                }}
              />
            </V2PageHero>

            <InboxCaptureBento />
            <InboxFilingChapter />
            <InboxEmptyChapter />

            <V2WorksWithStrip
              heading="Works with the rest."
              headingMuted="Inbox is where things start."
              items={INBOX_WORKS_WITH}
            />

            <V2TwoColFaq
              id="inbox-faq"
              eyebrow="FAQ"
              title="Inbox, answered."
              subtitle="Something else? Email hey@memrynote.com."
              items={INBOX_FAQ}
              moreLink={{ label: 'Read all FAQs', to: '/faq' }}
            />

            <V2FinalCta location="inbox-closing" secondaryAction="pricing" />
          </main>
        )}
      </V2PageShell>
    </>
  )
}
