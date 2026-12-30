import type { DemoSceneId } from '@/v2/types'
import { V2CaptureMarquee } from '@/v2/components/V2CaptureMarquee'
import { V2FinalCta, V2FounderSignoff } from '@/v2/components/V2ClosingSections'
import { FeatureToggleDemo, ImportWheelTile, VaultCoreTiles } from '@/v2/components/V2OwnTiles'
import {
  ChapterHeading,
  FeatureIntro,
  DemoJumpButton,
  RailChapter
} from '@/v2/components/V2Primitives'
import { ConvertTargetTile, FolderSuggestionsTile } from '@/v2/components/V2TriageTiles'
import { heroTestimonial } from '@/v2/data/testimonials'

export function HomeHeroQuote() {
  const { source, quote } = heroTestimonial
  return (
    <figure className="hero-quote mx-auto flex w-full max-w-[860px] flex-col items-center gap-5 px-5 pt-16 text-center sm:px-6 sm:pt-20 lg:pt-24">
      <blockquote className="text-[clamp(1.25rem,2.2vw,1.75rem)] leading-[1.4] font-medium tracking-[-0.025em] text-balance text-[var(--v2-ink-soft)] [&_strong]:font-medium [&_strong]:text-[var(--v2-ink)]">
        “{quote}”
      </blockquote>
      <figcaption className="text-[15px] leading-5 text-[var(--v2-ink-soft)]">
        <a
          href={source.href}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-sm underline decoration-[var(--v2-rule-strong)] underline-offset-4 transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          {source.author} on {source.name}
        </a>
      </figcaption>
    </figure>
  )
}

export function HomeInboxSection({ onJumpToDemo }: { onJumpToDemo: (scene: DemoSceneId) => void }) {
  return (
    <RailChapter id="v2-inbox">
      <FeatureIntro
        name="Capture"
        title="Save it now. Sort it later."
        description="Send links, voice notes and web clips to one inbox."
        to="/features/inbox"
      />
      <V2CaptureMarquee />
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-[18px] pt-10 lg:grid-cols-2">
        <FolderSuggestionsTile />
        <ConvertTargetTile />
      </div>
      <DemoJumpButton scene="inbox" onJump={onJumpToDemo} />
    </RailChapter>
  )
}

export function HomeVaultSection() {
  return (
    <RailChapter id="v2-vault">
      <FeatureIntro
        name="Protect"
        title="Your notes live on your device."
        description="If you turn on sync, your device encrypts each note before sending it."
        to="/security"
      />
      <div className="w-full max-w-[1080px]">
        <VaultCoreTiles />
      </div>
    </RailChapter>
  )
}

export function HomeFeatureToggleSection() {
  return (
    <RailChapter id="v2-features-off">
      <div className="grid w-full max-w-[1080px] grid-cols-1 items-center gap-8 rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-8 lg:grid-cols-[1fr_600px] lg:gap-12 lg:p-10">
        <div className="flex flex-col gap-4">
          <h2 className="v2-h2 text-[var(--v2-ink)]">Turn off what you don’t use.</h2>
          <p className="text-[17px] leading-[1.5] text-pretty text-[var(--v2-ink-soft)] sm:text-[19px]">
            No calendar habit? Switch it off and it leaves no gap behind.
          </p>
        </div>
        <FeatureToggleDemo />
      </div>
    </RailChapter>
  )
}

export function HomeImportSection() {
  return (
    <RailChapter id="v2-import">
      <ChapterHeading line1="Bring everything." line2="Leave nothing behind." />
      <ImportWheelTile />
    </RailChapter>
  )
}

export function HomeClosingSection() {
  return (
    <V2FinalCta location="home-closing">
      <div className="flex w-full max-w-[720px] flex-col items-center gap-8 pb-20 sm:pb-24">
        <p className="text-start text-[clamp(1.25rem,2.2vw,1.75rem)] leading-[1.4] font-medium tracking-[-0.025em] text-pretty text-[var(--v2-ink)] sm:text-center">
          I built memrynote because my day lived in four apps, and none of them were mine. So I made
          one calm place that runs on my own machine and encrypts before it syncs.
        </p>
        <V2FounderSignoff />
      </div>
    </V2FinalCta>
  )
}
