import { Link } from 'react-router'
import { ALTERNATIVES, COMPARE_CARDS, type AlternativeConfig } from '@/lib/alternatives'
import { PAGE_META } from '@/lib/seo'
import { V2ArrowRightIcon } from '@/v2/components/V2InnerPrimitives'
import { MemryMark, RailChapter } from '@/v2/components/V2Primitives'
import type { AlternativeEnhancement } from './types'
import { MigrationStepVisualCard } from './migration-visuals'

export function AlternativeDetails({
  config,
  enhancement
}: {
  config: AlternativeConfig
  enhancement: AlternativeEnhancement
}) {
  return (
    <RailChapter id="details" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <div className="grid w-full max-w-[1080px] grid-cols-1 gap-10 lg:grid-cols-[300px_1fr] lg:gap-16">
        <div className="flex flex-col items-start gap-3 lg:sticky lg:top-20 lg:self-start">
          <h2 className="text-[clamp(1.75rem,3vw,2.5rem)] font-medium leading-[1.08] tracking-[-0.035em] text-[var(--v2-ink)]">
            The details,
            <span className="v2-two block">answer first.</span>
          </h2>
          <p className="text-[15px] leading-[1.6] text-[var(--v2-ink-soft)]">
            {enhancement.detailsSubtitle}
          </p>
          <a
            href="#switch-steps"
            className="mt-2 inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)] transition-opacity hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span>Jump to migration steps</span>
            <V2ArrowRightIcon />
          </a>
        </div>

        <div className="flex w-full flex-col">
          <div className="flex flex-col border-b border-[var(--v2-rule)]">
            {config.sections.map((section) => (
              <article
                key={section.heading}
                className="flex flex-col gap-3 border-t border-[var(--v2-rule)] py-7 sm:py-8"
              >
                <h3 className="text-[21px] font-semibold leading-[1.28] tracking-[-0.02em] text-[var(--v2-ink)] sm:text-[24px]">
                  {section.heading}
                </h3>
                <p className="text-[16px] leading-[1.7] text-[var(--v2-ink-soft)] sm:text-[17px]">
                  {section.body}
                </p>
              </article>
            ))}
          </div>

          {/* Honest trade-offs card: Switch vs Stay */}
          <div className="mt-10 grid grid-cols-1 gap-3.5 md:grid-cols-2">
            <div className="flex flex-col gap-3.5 rounded-[22px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] p-6 shadow-[var(--v2-obj-shadow)]">
              <div className="flex items-center gap-2">
                <MemryMark width={18} height={14} />
                <h3 className="text-[16px] font-semibold text-[var(--v2-ink)]">
                  Switch to memrynote if…
                </h3>
              </div>
              <ul className="space-y-2.5 text-[14.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
                {enhancement.honestTradeoff.switchIf.map((point) => (
                  <li key={point} className="flex items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--v2-green)]"
                    />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-3.5 rounded-[22px] bg-[var(--v2-tile)] p-6">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full bg-[var(--v2-ink-faint)]"
                />
                <h3 className="text-[16px] font-semibold text-[var(--v2-ink)]">
                  Stay with {config.competitor} if…
                </h3>
              </div>
              <ul className="space-y-2.5 text-[14.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
                {enhancement.honestTradeoff.stayIf.map((point) => (
                  <li key={point} className="flex items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--v2-ink-faint)]"
                    />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Related deep-dive guides when configured */}
          {config.related && config.related.length > 0 && (
            <div className="mt-8 rounded-[22px] border border-[var(--v2-rule)] bg-[var(--v2-surface-subtle)] p-6">
              <p className="v2-font-ui text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
                Keep reading
              </p>
              <div className="mt-3 flex flex-col divide-y divide-[var(--v2-rule)]">
                {config.related.map((item) => (
                  <Link
                    key={item.href}
                    to={item.href}
                    className="group flex items-center justify-between gap-4 py-3 first:pt-1 last:pb-0 focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                  >
                    <div className="min-w-0">
                      <p className="text-[15px] font-medium text-[var(--v2-ink)] transition-colors group-hover:text-[var(--v2-badge-warm-accent)]">
                        {item.label}
                      </p>
                      <p className="mt-0.5 text-[13.5px] leading-[1.5] text-[var(--v2-ink-soft)]">
                        {item.description}
                      </p>
                    </div>
                    <V2ArrowRightIcon className="size-4 text-[var(--v2-ink-faint)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--v2-badge-warm-accent)]" />
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </RailChapter>
  )
}

export function AlternativePricing({
  config,
  enhancement
}: {
  config: AlternativeConfig
  enhancement: AlternativeEnhancement
}) {
  const card = COMPARE_CARDS[config.pageKey]

  return (
    <RailChapter id="pricing" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <div className="flex w-full max-w-[1080px] flex-col items-center">
        <h2 className="v2-h2 mx-auto flex max-w-[46rem] flex-col items-center text-center">
          <span className="text-[var(--v2-ink)]">Pricing,</span>
          <span className="v2-two block">side by side.</span>
        </h2>

        <div className="mt-12 grid w-full grid-cols-1 gap-3.5 md:grid-cols-2 lg:mt-16">
          {/* memrynote elevated pricing card matching Paper JGQ-0 */}
          <article className="flex flex-col justify-between gap-5 rounded-[24px] border border-[var(--v2-rule)] border-t-[3px] border-t-[var(--v2-accent)] bg-[var(--v2-sheet)] px-7 pb-7 pt-8 shadow-[var(--v2-obj-shadow)] sm:px-8">
            <div className="flex flex-col gap-5">
              <div className="flex items-center gap-2.5">
                <MemryMark width={22} height={18} />
                <span className="text-[18px] font-semibold leading-5.5 text-[var(--v2-ink)]">
                  memrynote
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <p className="text-[clamp(1.625rem,2.6vw,2.125rem)] font-semibold leading-[1.14] tracking-[-0.03em] text-[var(--v2-ink)]">
                  Free on your device
                </p>
                <p className="text-[15.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
                  The whole app, no account, no time limit. Commercial use included.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 border-t border-[var(--v2-rule)] pt-4.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-[15px]">
                <span className="text-[var(--v2-ink)]">Encrypted sync, Plus</span>
                <span className="font-semibold text-[var(--v2-ink)]">
                  $4/mo yearly · $5 monthly
                </span>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-[15px]">
                <span className="text-[var(--v2-ink)]">Encrypted sync, Pro</span>
                <span className="font-semibold text-[var(--v2-ink)]">
                  $8/mo yearly · $10 monthly
                </span>
              </div>
              <p className="pt-1 text-[13px] leading-[1.45] text-[var(--v2-ink-faint)]">
                14-day refund on every paid plan. If billing stops, sync pauses and the app keeps
                working on your device.
              </p>
            </div>
          </article>

          {/* Competitor pricing card matching Paper JH6-0 */}
          <article className="flex flex-col justify-between gap-5 rounded-[24px] bg-[var(--v2-tile)] px-7 pb-7 pt-8 sm:px-8">
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-2.5">
                {card && (
                  <img
                    src={`/compare-logos/${card.logo}`}
                    alt=""
                    width={20}
                    height={20}
                    className="size-5 shrink-0 rounded-[4px] object-contain"
                  />
                )}
                <span className="text-[18px] font-semibold leading-5.5 text-[var(--v2-ink)]">
                  {config.competitor}
                </span>
              </div>

              <p className="text-[clamp(1.375rem,2.1vw,1.75rem)] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--v2-ink)]">
                {enhancement.competitorPricing.headline}
              </p>
              <p className="text-[16px] leading-[1.55] text-[var(--v2-ink-soft)]">
                {enhancement.competitorPricing.summary}
              </p>

              <ul className="space-y-2 border-t border-[var(--v2-rule)] pt-4 text-[14px] leading-[1.5] text-[var(--v2-ink-soft)]">
                {enhancement.competitorPricing.bullets.map((bullet) => (
                  <li key={bullet} className="flex items-start gap-2">
                    <span
                      aria-hidden="true"
                      className="mt-2 size-1 shrink-0 rounded-full bg-[var(--v2-ink-faint)]"
                    />
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            </div>

            <p className="text-[13px] leading-4.5 text-[var(--v2-ink-faint)]">
              {enhancement.competitorPricing.asOf}
            </p>
          </article>
        </div>
      </div>
    </RailChapter>
  )
}

export function AlternativeSwitchSteps({ enhancement }: { enhancement: AlternativeEnhancement }) {
  return (
    <RailChapter id="switch-steps" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-36">
      <div className="flex w-full max-w-[1080px] flex-col items-center">
        <h2 className="v2-h2 mx-auto flex max-w-[46rem] flex-col items-center text-center">
          <span className="text-[var(--v2-ink)]">{enhancement.migrationHeading}</span>
          <span className="v2-two block">in three steps.</span>
        </h2>

        <ol className="mt-12 grid w-full grid-cols-1 gap-3.5 md:grid-cols-3 lg:mt-16">
          {enhancement.migrationSteps.map((step, idx) => (
            <li
              key={step.title}
              className="flex min-w-0 flex-col justify-between gap-6 rounded-[28px] bg-[var(--v2-tile)] p-6"
            >
              <div className="flex flex-col gap-3.5">
                <span className="flex size-7.5 items-center justify-center rounded-full border border-[var(--v2-rule)] bg-[var(--v2-sheet)] text-[14px] font-semibold text-[var(--v2-ink)]">
                  {idx + 1}
                </span>
                <h3 className="text-[19px] font-medium leading-[1.32] tracking-[-0.015em] text-[var(--v2-ink)] sm:text-[20px]">
                  {step.title} <span className="text-[var(--v2-ink-soft)]">{step.description}</span>
                </h3>
              </div>
              <MigrationStepVisualCard visual={step.visual} />
            </li>
          ))}
        </ol>

        <div className="mt-5 flex w-full items-start gap-3 px-2 sm:px-6">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[var(--v2-ink-faint)]"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5M12 8h.01" />
          </svg>
          <p className="text-[14px] leading-[1.55] text-[var(--v2-ink-soft)]">
            {enhancement.migrationNote}
          </p>
        </div>
      </div>
    </RailChapter>
  )
}

export function AlternativeRelatedComparisons({
  enhancement
}: {
  enhancement: AlternativeEnhancement
}) {
  const siblings = enhancement.siblingKeys
    .map((key) => ALTERNATIVES.find((a) => a.pageKey === key))
    .filter((item): item is AlternativeConfig => Boolean(item))

  return (
    <RailChapter id="related-comparisons" bodyClassName="px-5 sm:px-8 lg:px-12 py-16 sm:py-24">
      <div className="flex w-full max-w-[1080px] flex-col items-center">
        <div className="flex w-full flex-col items-center justify-between gap-4 sm:flex-row">
          <h2 className="text-center text-[clamp(1.5rem,2.6vw,2.125rem)] font-medium leading-[1.15] tracking-[-0.03em] text-[var(--v2-ink)] sm:text-start">
            Compare <span className="v2-two">similar apps.</span>
          </h2>
          <Link
            to="/compare"
            className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)] transition-opacity hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <span>See all 19 comparisons</span>
            <V2ArrowRightIcon />
          </Link>
        </div>

        <div className="mt-8 grid w-full grid-cols-1 gap-3.5 md:grid-cols-3">
          {siblings.map((alt) => {
            const meta = PAGE_META[alt.pageKey]
            const card = COMPARE_CARDS[alt.pageKey]
            return (
              <Link
                key={alt.pageKey}
                to={meta.path}
                className="group flex flex-col justify-between gap-5 rounded-[22px] bg-[var(--v2-tile)] p-6 text-start transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[var(--v2-obj-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
              >
                <div className="flex flex-col gap-3.5">
                  <span className="flex size-11 items-center justify-center rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] shadow-sm">
                    {card && (
                      <img
                        src={`/compare-logos/${card.logo}`}
                        alt=""
                        width={24}
                        height={24}
                        loading="lazy"
                        className="size-6 object-contain"
                      />
                    )}
                  </span>
                  <div className="flex flex-col gap-1.5">
                    <h3 className="text-[17px] font-semibold leading-5.5 tracking-[-0.01em] text-[var(--v2-ink)]">
                      memrynote vs {alt.competitor}
                    </h3>
                    <p className="text-[14px] leading-5 text-[var(--v2-ink-soft)]">
                      {card?.tagline}
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--v2-badge-warm-accent)]">
                  <span>Compare</span>
                  <V2ArrowRightIcon className="transition-transform duration-200 group-hover:translate-x-0.5" />
                </span>
              </Link>
            )
          })}
        </div>
      </div>
    </RailChapter>
  )
}
