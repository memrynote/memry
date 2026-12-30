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
import { JOURNAL_FAQ, JOURNAL_WORKS_WITH } from '@/v2/pages/journal/journal-data'
import { JournalDayBento } from '@/v2/pages/journal/JournalDayBento'
import {
  JournalFilesChapter,
  JournalLookBackChapter
} from '@/v2/pages/journal/JournalLookBackAndFiles'

function JournalBadgeIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2zM22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function JournalFeaturePage() {
  return (
    <>
      <PageHead page="journal" faqs={JOURNAL_FAQ} />
      <V2PageShell contentId="v2-journal-content">
        {({ theme }) => (
          <main className="flex w-full flex-col">
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<JournalBadgeIcon />}>
                  Journal
                </V2EyebrowBadge>
              }
              line1="A private journal,"
              line2="one page a day."
              subtitle="Each day is a plain Markdown file in a folder you own. Your schedule and tasks sit beside the page, past years below it. Sync is end-to-end encrypted."
              actions={
                <>
                  <V2DownloadSplitButton location="journal-hero" />
                  <Link to="/features" className="v2-btn v2-btn-ghost">
                    <span>All features</span>
                    <V2ArrowRightIcon />
                  </Link>
                </>
              }
            >
              <V2ShowcaseFrame
                theme={theme}
                lightSrc="/hero-v2/light/journal.webp"
                darkSrc="/hero-v2/dark/journal.webp"
                alt="MemryNote Daily Journal with wiki-links, embedded 30-day sleep chart, and right day panel calendar"
                companion={{
                  kind: 'iphone',
                  side: 'end',
                  lightSrc: '/hero-v2/iphone/light/journal.webp',
                  darkSrc: '/hero-v2/iphone/dark/journal.webp',
                  alt: 'MemryNote iPhone daily journal synced with desktop'
                }}
              />
            </V2PageHero>

            <JournalDayBento />
            <JournalLookBackChapter />
            <JournalFilesChapter />

            <V2WorksWithStrip
              heading="Works with"
              headingMuted="the rest."
              items={JOURNAL_WORKS_WITH}
            />

            <V2TwoColFaq
              id="journal-faq"
              eyebrow="FAQ"
              title="Journal, answered."
              subtitle="Something else? Email hey@memrynote.com."
              items={JOURNAL_FAQ}
              moreLink={{ label: 'Read all FAQs', to: '/faq' }}
            />

            <V2FinalCta location="journal-closing" secondaryAction="pricing" />
          </main>
        )}
      </V2PageShell>
    </>
  )
}
