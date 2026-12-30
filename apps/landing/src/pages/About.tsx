import { StarAppeal } from '@/components/StarAppeal'
import { PageHead } from '@/components/shared/PageHead'
import { V2FinalCta, V2FounderSignoff } from '@/v2/components/V2ClosingSections'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { MemryMark, RailChapter } from '@/v2/components/V2Primitives'
import { ABOUT_JSON_LD } from '@/v2/pages/about/about-data'
import {
  AboutContactSection,
  AboutDifferentSection,
  AboutFaqSection,
  AboutKeyFactsSection,
  AboutTeamSection,
  AboutWhatItDoesSection
} from '@/v2/pages/about/AboutSections'

export function AboutPage() {
  return (
    <V2PageShell contentId="about-content">
      <PageHead page="about" pageJsonLd={ABOUT_JSON_LD} />

      <V2PageHero
        badge={
          <V2EyebrowBadge
            tone="warm"
            icon={
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-[2px] bg-[var(--v2-badge-warm-accent)]"
              />
            }
          >
            About
          </V2EyebrowBadge>
        }
        line1="About memrynote."
        line2="Built by one person."
        subtitle={
          <span className="flex flex-col gap-3.5">
            <span>
              memrynote is a local-first app that keeps notes, tasks, a daily journal and a calendar
              in one end-to-end encrypted workspace, for people who want their thinking private and
              on their own devices.
            </span>
            <span className="text-[15.5px] leading-[1.55] sm:text-[16px]">
              Free for local use, open source, and built independently by one developer.
            </span>
          </span>
        }
      />

      {/* Founder letter + Kaan signature + Zeytin cat polaroid */}
      <RailChapter
        id="founder-letter"
        bodyClassName="px-5 sm:px-6 pt-24 sm:pt-32 lg:pt-40 pb-24 sm:pb-32 lg:pb-40"
      >
        <div className="flex w-full max-w-[780px] flex-col items-center gap-7 lg:gap-9">
          <p className="w-full text-start text-[clamp(1.375rem,2.6vw,2.25rem)] font-medium leading-[1.35] tracking-[-0.03em] text-[var(--v2-ink)] lg:text-center">
            I built memrynote because my day lived in four apps, and none of them were mine. Inbox
            in one, calendar in another, notes in a third, all on servers I’d never see.
          </p>
          <p className="v2-two w-full text-start text-[clamp(1.375rem,2.6vw,2.25rem)] font-medium leading-[1.35] tracking-[-0.03em] lg:text-center">
            So I made one calm place that runs on my own machine, encrypts before it syncs, and lets
            the agent I already pay for read my notes.
          </p>
          <p className="v2-two w-full text-start text-[clamp(1.375rem,2.6vw,2.25rem)] font-medium leading-[1.35] tracking-[-0.03em] lg:text-center">
            It’s free on your device. Pay only if you want sync, and if you stop, your notes stay.
          </p>

          <div className="flex flex-col items-center pt-3 text-[clamp(1.75rem,3.2vw,2.75rem)] font-medium leading-[1.15] tracking-[-0.035em] text-[var(--v2-ink)]">
            <div className="flex items-center gap-2.5 lg:gap-3.5">
              <span>Let</span>
              <MemryMark
                width={42}
                height={34}
                className="h-[26px] w-[32px] lg:h-[34px] lg:w-[42px]"
              />
              <span>memrynote</span>
            </div>
            <div>hold the thread.</div>
          </div>

          <V2FounderSignoff />
        </div>
      </RailChapter>

      <AboutTeamSection />
      <StarAppeal placement="about" />
      <AboutWhatItDoesSection />
      <AboutDifferentSection />
      <AboutContactSection />
      <AboutKeyFactsSection />
      <AboutFaqSection />

      <V2FinalCta location="about-closing" secondaryAction="pricing" />
    </V2PageShell>
  )
}
