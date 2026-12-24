import { Link } from 'react-router'
import type { AltCell, AlternativeConfig } from '@/lib/alternatives'
import { COMPARE_CARDS } from '@/lib/alternatives'
import { V2DownloadSplitButton } from '@/v2/components/V2DownloadSplitButton'
import { V2EyebrowBadge, V2ShowcaseFrame } from '@/v2/components/V2InnerPrimitives'
import { MemryMark, RailChapter } from '@/v2/components/V2Primitives'
import type { V2Theme } from '@/v2/types'
import type { AlternativeEnhancement } from './types'
import { AlternativeBentoVisual } from './visuals'

function MatrixCheckGlyph() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Yes"
      className="shrink-0 text-[var(--v2-green)]"
    >
      <path d="m5 12 5 5 9-10" />
    </svg>
  )
}

function MatrixPartialGlyph({ showLabel = true }: { showLabel?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[var(--v2-badge-warm-accent)]">
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        aria-label={showLabel ? undefined : 'Partial'}
        aria-hidden={showLabel ? 'true' : undefined}
        className="shrink-0"
      >
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.2" />
        <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
      </svg>
      {showLabel && <span className="text-[13px] font-medium leading-4">Partial</span>}
    </span>
  )
}

function MatrixNoGlyph() {
  return (
    <span aria-label="No" className="text-[15px] leading-4.5 text-[var(--v2-ink-faint)]">
      —
    </span>
  )
}

function MatrixCellValue({
  value,
  badge,
  compact = false
}: {
  value: AltCell
  badge?: string
  compact?: boolean
}) {
  if (value === true) {
    return (
      <span
        className={`inline-flex items-center justify-center ${compact ? 'flex-col gap-0.5' : 'gap-2'}`}
      >
        <MatrixCheckGlyph />
        {badge && (
          <span className="text-[11px] leading-3.5 text-[var(--v2-ink-faint)]">{badge}</span>
        )}
      </span>
    )
  }
  if (value === 'partial') {
    return <MatrixPartialGlyph showLabel={!compact} />
  }
  return <MatrixNoGlyph />
}

export function AlternativeHero({
  config,
  enhancement
}: {
  config: AlternativeConfig
  enhancement: AlternativeEnhancement
}) {
  const card = COMPARE_CARDS[config.pageKey]
  const shortAnswer = enhancement.shortAnswerOverride ?? config.intro

  return (
    <section className="relative flex w-full flex-col items-center overflow-hidden px-5 pb-16 pt-14 text-center sm:px-8 sm:pb-24 sm:pt-20 lg:px-12 lg:pt-24">
      <div
        aria-hidden="true"
        className="v2-hero-grid-top pointer-events-none absolute start-1/2 top-0 h-[26rem] w-screen -translate-x-1/2 rtl:translate-x-1/2"
      />
      <div
        aria-hidden="true"
        style={{ backgroundImage: 'var(--v2-hero-glow-top)' }}
        className="pointer-events-none absolute start-1/2 top-[-14rem] h-[34rem] w-[58rem] -translate-x-1/2 rtl:translate-x-1/2"
      />

      {/* Breadcrumb nav for SEO & orientation */}
      <nav
        aria-label="Breadcrumb"
        className="v2-font-ui relative z-10 mb-5 flex items-center gap-2 text-[12.5px] text-[var(--v2-ink-faint)]"
      >
        <Link
          to="/compare"
          className="transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
        >
          Compare
        </Link>
        <span aria-hidden="true">/</span>
        <span className="text-[var(--v2-ink-soft)]">memrynote vs {config.competitor}</span>
      </nav>

      {/* Eyebrow badge with real competitor logo */}
      <div className="relative z-10 mb-5">
        <V2EyebrowBadge
          tone="warm"
          icon={
            <span className="inline-flex items-center gap-1.5">
              <MemryMark width={14} height={11} />
              <span className="text-[10.5px] opacity-60">vs</span>
              {card && (
                <img
                  src={`/compare-logos/${card.logo}`}
                  alt=""
                  width={15}
                  height={15}
                  className="size-3.5 shrink-0 rounded-[3px] object-contain"
                />
              )}
            </span>
          }
        >
          {config.eyebrow}
        </V2EyebrowBadge>
      </div>

      {/* H1 */}
      <h1 className="relative z-10 flex max-w-[58rem] flex-col items-center text-center text-[clamp(2.125rem,4.6vw,4rem)] font-medium leading-[1.06] tracking-[-0.04em] text-balance">
        <span className="text-[var(--v2-ink)]">{config.heading}</span>
        <span className="v2-two block">{config.headingAccent}</span>
      </h1>

      {/* Sharp subtitle */}
      <p className="relative z-10 mx-auto mt-5 max-w-[38rem] text-center text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
        {enhancement.heroSubtitle}
      </p>

      {/* CTAs */}
      <div className="relative z-20 mt-8 flex flex-wrap items-center justify-center gap-2.5">
        <V2DownloadSplitButton location={`${config.pageKey}-hero`} />
        <Link to="/pricing" className="v2-btn v2-btn-ghost">
          See pricing
        </Link>
        <Link to="/ios-beta" className="v2-btn v2-btn-ghost">
          Join the iPhone beta
        </Link>
      </div>

      <p className="relative z-10 mt-4 text-[13px] leading-[18px] text-[var(--v2-ink-soft)]">
        {enhancement.heroMicrocopy}
      </p>

      {/* Short answer card matching Paper I50-0 */}
      <div className="relative z-10 mt-12 flex w-full max-w-[1080px] flex-col gap-5 rounded-[28px] bg-[var(--v2-tile)] px-6 py-7 text-start sm:mt-16 sm:px-10 sm:py-9 lg:flex-row lg:gap-12">
        <div className="flex shrink-0 flex-row items-baseline justify-between gap-2 lg:w-[200px] lg:flex-col lg:justify-start lg:pt-1">
          <span className="v2-font-ui text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-soft)]">
            The short answer
          </span>
          <span className="v2-font-ui text-[13px] text-[var(--v2-ink-faint)]">As of mid-2026</span>
        </div>
        <p className="flex-1 text-[16px] leading-[1.65] text-[var(--v2-ink)] sm:text-[18px]">
          {shortAnswer}
        </p>
      </div>
    </section>
  )
}

export function AlternativeMatrix({
  config,
  enhancement
}: {
  config: AlternativeConfig
  enhancement: AlternativeEnhancement
}) {
  const card = COMPARE_CARDS[config.pageKey]

  return (
    <RailChapter
      id="comparison-matrix"
      bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36"
    >
      <div className="flex w-full max-w-[1080px] flex-col items-center">
        <h2 className="v2-h2 mx-auto flex max-w-[46rem] flex-col items-center text-center">
          <span className="text-[var(--v2-ink)]">memrynote vs {config.competitor},</span>
          <span className="v2-two block">row by row.</span>
        </h2>
        <p className="mt-4 max-w-[35rem] text-center text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[18px]">
          {enhancement.matrixSubtitle}
        </p>

        {/* Matrix table container matching Paper I6T-0 & L90-0 */}
        <div className="mt-12 w-full overflow-hidden rounded-[28px] bg-[var(--v2-tile)] pb-4 pt-3 sm:mt-16 sm:pb-7 sm:pt-4">
          {/* Desktop / tablet table */}
          <div className="hidden md:block">
            <div className="grid grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)_minmax(0,1fr)] items-end">
              <div className="pb-3.5 ps-7">
                <span className="v2-font-ui text-[12px] font-semibold uppercase tracking-[0.05em] text-[var(--v2-ink-faint)]">
                  Feature
                </span>
              </div>
              <div className="flex h-[84px] flex-col items-center justify-center gap-1 rounded-t-[16px] border-t-[3px] border-t-[var(--v2-accent)] bg-[var(--v2-sheet)] px-3">
                <div className="flex items-center gap-2">
                  <MemryMark width={20} height={16} />
                  <span className="text-[17px] font-semibold leading-5 text-[var(--v2-ink)]">
                    memrynote
                  </span>
                </div>
                <span className="text-[12.5px] leading-4 text-[var(--v2-ink-faint)]">
                  Free · sync from $4/mo
                </span>
              </div>
              <div className="flex h-[84px] flex-col items-center justify-center gap-1 px-3">
                <div className="flex items-center gap-2">
                  {card && (
                    <img
                      src={`/compare-logos/${card.logo}`}
                      alt=""
                      width={18}
                      height={18}
                      className="size-4.5 shrink-0 rounded-[4px] object-contain"
                    />
                  )}
                  <span className="text-[17px] font-semibold leading-5 text-[var(--v2-ink)]">
                    {config.competitor}
                  </span>
                </div>
                <span className="text-[12.5px] leading-4 text-[var(--v2-ink-faint)]">
                  {enhancement.competitorPriceShort}
                </span>
              </div>
            </div>

            <div className="flex flex-col">
              {config.rows.map((row) => {
                const isSyncRow =
                  enhancement.syncRowBadge && row.feature.toLowerCase().includes('encrypted sync')
                return (
                  <div
                    key={row.feature}
                    className="grid grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)_minmax(0,1fr)] items-stretch border-t border-[var(--v2-rule)]"
                  >
                    <div className="flex items-center py-3.5 pe-4 ps-7 text-[15.5px] leading-5 text-[var(--v2-ink)]">
                      {row.feature}
                    </div>
                    <div className="flex min-h-[52px] items-center justify-center bg-[var(--v2-sheet)] px-3">
                      <MatrixCellValue
                        value={row.memry}
                        badge={isSyncRow ? enhancement.syncRowBadge : undefined}
                      />
                    </div>
                    <div className="flex min-h-[52px] items-center justify-center px-3">
                      <MatrixCellValue value={row.competitor} />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Mobile compact 3-column table matching Paper KNJ-0 L90-0 */}
          <div className="md:hidden">
            <div className="grid grid-cols-[minmax(0,1fr)_84px_84px] items-end">
              <div className="pb-3 ps-4">
                <span className="v2-font-ui text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--v2-ink-faint)]">
                  Feature
                </span>
              </div>
              <div className="flex h-16 flex-col items-center justify-center gap-1 rounded-t-[12px] border-t-[3px] border-t-[var(--v2-accent)] bg-[var(--v2-sheet)] px-1">
                <MemryMark width={18} height={14} />
                <span className="text-[11px] font-semibold text-[var(--v2-ink)]">memrynote</span>
              </div>
              <div className="flex h-16 flex-col items-center justify-center gap-1 px-1">
                {card && (
                  <img
                    src={`/compare-logos/${card.logo}`}
                    alt=""
                    width={16}
                    height={16}
                    className="size-4 shrink-0 rounded-[3px] object-contain"
                  />
                )}
                <span className="max-w-[78px] truncate text-[11px] font-semibold text-[var(--v2-ink)]">
                  {config.competitor}
                </span>
              </div>
            </div>

            {config.rows.map((row) => {
              const isSyncRow =
                enhancement.syncRowBadge && row.feature.toLowerCase().includes('encrypted sync')
              return (
                <div
                  key={row.feature}
                  className="grid grid-cols-[minmax(0,1fr)_84px_84px] items-stretch border-t border-[var(--v2-rule)]"
                >
                  <div className="flex items-center py-3 pe-2 ps-4 text-[13.5px] leading-[1.35] text-[var(--v2-ink)]">
                    {row.feature}
                  </div>
                  <div className="flex min-h-[52px] items-center justify-center bg-[var(--v2-sheet)] px-1">
                    <MatrixCellValue
                      value={row.memry}
                      badge={isSyncRow ? enhancement.syncRowBadge : undefined}
                      compact
                    />
                  </div>
                  <div className="flex min-h-[52px] items-center justify-center px-1">
                    <MatrixCellValue value={row.competitor} compact />
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Legend + footnote */}
        <div className="mt-5 flex w-full flex-col items-start justify-between gap-4 px-2 sm:flex-row sm:items-start sm:px-7">
          <div className="flex flex-wrap items-center gap-4 text-[13px] text-[var(--v2-ink-soft)]">
            <span className="inline-flex items-center gap-1.5">
              <MatrixCheckGlyph />
              <span>Yes</span>
            </span>
            <MatrixPartialGlyph />
            <span className="inline-flex items-center gap-1.5">
              <MatrixNoGlyph />
              <span>No</span>
            </span>
          </div>
          <p className="max-w-[34rem] text-[13px] leading-[1.5] text-[var(--v2-ink-faint)] sm:text-end">
            {config.footnote}
          </p>
        </div>
      </div>
    </RailChapter>
  )
}

export function AlternativeWhySwitch({
  enhancement,
  theme
}: {
  enhancement: AlternativeEnhancement
  theme: V2Theme
}) {
  const [card1, card2, card3, card4] = enhancement.bentoCards
  const scene = enhancement.preview.scene

  return (
    <RailChapter id="why-switch" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <div className="flex w-full max-w-[1080px] flex-col items-center">
        <h2 className="v2-h2 mx-auto flex max-w-[46rem] flex-col items-center text-center">
          <span className="text-[var(--v2-ink)]">{enhancement.whySwitchLine1}</span>
          <span className="v2-two block">{enhancement.whySwitchLine2}</span>
        </h2>

        {/* 2-row asymmetric bento matching Paper IWZ-0 */}
        <div className="mt-12 flex w-full flex-col gap-3.5 lg:mt-16">
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-[1.95fr_1fr]">
            <article className="flex min-w-0 flex-col justify-between gap-7 overflow-hidden rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
              <h3 className="max-w-[38rem] text-[19px] font-medium leading-[1.32] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
                {card1.title} <span className="text-[var(--v2-ink-soft)]">{card1.description}</span>
              </h3>
              <AlternativeBentoVisual visual={card1.visual} />
            </article>

            <article className="flex min-w-0 flex-col justify-between gap-7 overflow-hidden rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
              <h3 className="text-[19px] font-medium leading-[1.32] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
                {card2.title} <span className="text-[var(--v2-ink-soft)]">{card2.description}</span>
              </h3>
              <AlternativeBentoVisual visual={card2.visual} />
            </article>
          </div>

          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-[1fr_1.95fr]">
            <article className="flex min-w-0 flex-col justify-between gap-7 overflow-hidden rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
              <h3 className="text-[19px] font-medium leading-[1.32] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
                {card3.title} <span className="text-[var(--v2-ink-soft)]">{card3.description}</span>
              </h3>
              <AlternativeBentoVisual visual={card3.visual} />
            </article>

            <article className="flex min-w-0 flex-col justify-between gap-7 overflow-hidden rounded-[28px] bg-[var(--v2-tile)] p-6 sm:p-7">
              <h3 className="max-w-[38rem] text-[19px] font-medium leading-[1.32] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[21px]">
                {card4.title} <span className="text-[var(--v2-ink-soft)]">{card4.description}</span>
              </h3>
              <AlternativeBentoVisual visual={card4.visual} />
            </article>
          </div>
        </div>

        {/* Real product screenshot tailored to this competitor's strongest replacement surface */}
        <div className="mt-14 flex w-full flex-col items-center rounded-[28px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] px-5 py-8 sm:mt-16 sm:px-8 sm:py-10">
          <span className="v2-feature-badge mb-3" data-badge-tone="peach">
            {enhancement.preview.eyebrow}
          </span>
          <h3 className="max-w-[38rem] text-center text-[22px] font-medium leading-[1.2] tracking-[-0.025em] text-[var(--v2-ink)] sm:text-[26px]">
            {enhancement.preview.title}
          </h3>
          <p className="mt-2.5 max-w-[38rem] text-center text-[15px] leading-[1.6] text-[var(--v2-ink-soft)]">
            {enhancement.preview.subtitle}
          </p>
          <div className="mt-7 w-full">
            <V2ShowcaseFrame
              theme={theme}
              lightSrc={`/hero-v2/light/${scene}.webp`}
              darkSrc={`/hero-v2/dark/${scene}.webp`}
              alt={enhancement.preview.caption}
              caption={enhancement.preview.caption}
            />
          </div>
        </div>
      </div>
    </RailChapter>
  )
}
