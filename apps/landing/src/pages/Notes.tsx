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
import { NOTES_FAQ, NOTES_WORKS_WITH } from '@/v2/pages/notes/notes-data'
import { NotesLinksBento } from '@/v2/pages/notes/NotesLinksBento'
import {
  NotesBlocksChapter,
  NotesPropertiesChapter
} from '@/v2/pages/notes/NotesPropertiesAndBlocks'

function NotesBadgeIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function NotesFeaturePage() {
  return (
    <>
      <PageHead page="notes" faqs={NOTES_FAQ} />
      <V2PageShell contentId="v2-notes-content">
        {({ theme }) => (
          <main className="flex w-full flex-col">
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<NotesBadgeIcon />}>
                  Notes
                </V2EyebrowBadge>
              }
              line1="Plain Markdown notes,"
              line2="linked as you type."
              subtitle="Every note is a .md file in a folder you pick. Type [[ to link one note to another, give notes typed properties, and list them in views. The files open in any editor."
              actions={
                <>
                  <V2DownloadSplitButton location="notes-hero" />
                  <Link to="/features" className="v2-btn v2-btn-ghost">
                    <span>All features</span>
                    <V2ArrowRightIcon />
                  </Link>
                </>
              }
            >
              <V2ShowcaseFrame
                theme={theme}
                lightSrc="/hero-v2/light/notes.webp"
                darkSrc="/hero-v2/dark/notes.webp"
                alt="MemryNote Notes editor showing a cover photo, tags, wiki-links, callout, and itinerary table in Markdown"
                companion={{
                  kind: 'ipad',
                  side: 'end',
                  lightSrc: '/hero-v2/ipad/light/notes.webp',
                  darkSrc: '/hero-v2/ipad/dark/notes.webp',
                  alt: 'MemryNote iPad landscape split view showing collections, tags, and Lisbon Notes with cover photo and callout'
                }}
              />
            </V2PageHero>

            <NotesLinksBento />
            <NotesPropertiesChapter />
            <NotesBlocksChapter />

            <V2WorksWithStrip
              heading="Works with the rest."
              headingMuted="Same vault, same links."
              items={NOTES_WORKS_WITH}
            />

            <V2TwoColFaq
              id="notes-faq"
              eyebrow="FAQ"
              title="Notes, answered."
              subtitle="Something else? Email hey@memrynote.com."
              items={NOTES_FAQ}
              moreLink={{ label: 'Read all FAQs', to: '/faq' }}
            />

            <V2FinalCta location="notes-closing" secondaryAction="pricing" />
          </main>
        )}
      </V2PageShell>
    </>
  )
}
