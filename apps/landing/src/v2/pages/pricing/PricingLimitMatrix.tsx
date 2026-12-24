import { Fragment, useState } from 'react'
import { Link } from 'react-router'
import { Check } from 'lucide-react'
import {
  CHECKOUT_RELEASE_TIMING,
  PLAN_COMPARISON_MATRIX,
  SYNC_PLAN_TIERS,
  type PlanComparisonValue,
  type SyncPlanId,
  type SyncPlanTier
} from '@/lib/constants'
import { trackLandingEvent } from '@/lib/analytics'
import { ChapterHeading, RailChapter } from '@/v2/components/V2Primitives'
import { PURCHASES_ENABLED, pricingTarget, type PricingCadence } from './pricing-helpers'

interface MatrixRow {
  readonly feature: string
  readonly free: PlanComparisonValue
  readonly plus: PlanComparisonValue
  readonly pro: PlanComparisonValue
  readonly believer: PlanComparisonValue
}

interface MatrixSection {
  readonly title: string
  readonly rows: readonly MatrixRow[]
}

/**
 * Mirrors PLAN_COMPARISON_MATRIX from constants.ts while reflecting shipped AI availability:
 * Optional AI features (assistant, search, suggestions) are shipped on every plan,
 * and only "Latest AI models" remains Coming soon.
 */
const V2_MATRIX_SECTIONS: readonly MatrixSection[] = PLAN_COMPARISON_MATRIX.sections.map(
  (section) => {
    if (section.title !== 'Optional AI features') return section
    return {
      title: section.title,
      rows: section.rows.map((row) => {
        if (row.feature === 'Latest AI models') {
          return {
            feature: row.feature,
            free: false,
            plus: false,
            pro: 'Coming soon',
            believer: 'Coming soon'
          }
        }
        return {
          feature: row.feature,
          free: true,
          plus: true,
          pro: true,
          believer: true
        }
      })
    }
  }
)

function planSubPrice(tier: SyncPlanTier, cadence: PricingCadence): string {
  if (tier.id === 'free') return '$0'
  if (tier.lifetimePrice !== null) return `$${tier.lifetimePrice} once`
  const price = cadence === 'annual' ? tier.annualMonthlyEquivalent : tier.monthlyPrice
  return `$${price}/mo`
}

function MatrixCellValue({ value }: { value: PlanComparisonValue }) {
  if (value === true) {
    return (
      <span className="inline-flex items-center justify-center">
        <Check className="size-4 text-[var(--v2-green)]" strokeWidth={2.6} aria-label="Included" />
      </span>
    )
  }
  if (value === false) {
    return (
      <span className="inline-flex items-center justify-center text-[var(--v2-ink-faint)]">
        <span
          aria-hidden="true"
          className="inline-block h-[2px] w-3 rounded-full bg-current opacity-50"
        />
        <span className="sr-only">Not included</span>
      </span>
    )
  }
  const isComingSoon = value === 'Coming soon' || value === 'Planned'
  return (
    <span
      className={
        isComingSoon
          ? 'inline-flex rounded-[6px] bg-[var(--v2-badge-stone-bg)] px-2 py-0.5 text-[12px] font-medium text-[var(--v2-badge-stone-fg)]'
          : 'text-[14px] font-medium text-[var(--v2-ink)]'
      }
    >
      {value}
    </span>
  )
}

export function PricingLimitMatrix({
  cadence,
  onCheckout
}: {
  cadence: PricingCadence
  onCheckout: (tier: SyncPlanTier) => void
}) {
  const [mobilePlan, setMobilePlan] = useState<SyncPlanId>('pro')

  const plans = PLAN_COMPARISON_MATRIX.plans.map((planId) => {
    const tier = SYNC_PLAN_TIERS.find((item) => item.id === planId)
    if (!tier) throw new Error(`Missing pricing tier for comparison table: ${planId}`)
    return { planId, tier }
  })

  const activeMobileTier = plans.find((p) => p.planId === mobilePlan)?.tier ?? plans[2].tier

  return (
    <RailChapter id="limits" bodyClassName="px-5 sm:px-8 lg:px-12 py-20 sm:py-28 lg:py-32">
      <ChapterHeading line1="Every limit," line2="printed plainly." className="pb-5! sm:pb-6!" />
      <p className="max-w-[34rem] text-center text-[16px] leading-[1.6] text-[var(--v2-ink-soft)] sm:text-[17px]">
        Local features stay free. Paid sync, storage, optional AI access, and supporter extras are
        split out plainly before checkout.
      </p>

      {/* Mobile: single-plan tabbed view matching Paper 41F-0 */}
      <div className="mt-10 w-full overflow-hidden rounded-[24px] bg-[var(--v2-tile)] p-4 md:hidden">
        <div
          role="tablist"
          aria-label="Choose a plan to inspect limits"
          className="grid grid-cols-4 gap-1 rounded-[12px] bg-[var(--v2-paper)] p-1"
        >
          {plans.map(({ planId, tier }) => {
            const active = mobilePlan === planId
            return (
              <button
                key={planId}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMobilePlan(planId)}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-[9px] py-2 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  active
                    ? 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-xs'
                    : 'text-[var(--v2-ink-soft)]'
                }`}
              >
                <span>{tier.name}</span>
                <span className="mt-0.5 text-[11px] font-normal text-[var(--v2-ink-soft)]">
                  {planSubPrice(tier, cadence)}
                </span>
              </button>
            )
          })}
        </div>

        <div className="mt-4 flex flex-col">
          {V2_MATRIX_SECTIONS.map((section) => (
            <div key={section.title}>
              <p className="pb-2 pt-5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
                {section.title}
              </p>
              <div className="divide-y divide-[var(--v2-rule)] border-t border-[var(--v2-rule)]">
                {section.rows.map((row) => (
                  <div
                    key={row.feature}
                    className="flex items-center justify-between gap-4 py-3.5 text-start"
                  >
                    <span className="text-[14px] leading-5 text-[var(--v2-ink)]">
                      {row.feature}
                    </span>
                    <span className="shrink-0 text-end">
                      <MatrixCellValue value={row[mobilePlan]} />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 border-t border-[var(--v2-rule)] pt-4">
          {!activeMobileTier.checkoutPlanId ? (
            <Link
              to="/download"
              onClick={() =>
                trackLandingEvent(
                  'landing_pricing_cta_click',
                  pricingTarget(activeMobileTier.id, cadence)
                )
              }
              className="v2-btn v2-btn-primary w-full"
            >
              {activeMobileTier.cta}
            </Link>
          ) : (
            <button
              type="button"
              disabled={!PURCHASES_ENABLED}
              onClick={() => onCheckout(activeMobileTier)}
              className="v2-btn v2-btn-primary w-full"
            >
              {PURCHASES_ENABLED ? activeMobileTier.cta : CHECKOUT_RELEASE_TIMING}
            </button>
          )}
        </div>
      </div>

      {/* Desktop: full 4-plan matrix tile matching Paper 3IP-0 */}
      <div className="mt-12 hidden w-full max-w-[1080px] overflow-x-auto rounded-[28px] bg-[var(--v2-tile)] p-6 md:block lg:p-8">
        <table className="w-full min-w-[780px] border-collapse">
          <thead>
            <tr>
              <th className="w-[34%] pb-5 ps-3 text-start text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
                Feature
              </th>
              {plans.map(({ tier }) => {
                const isRecommended = tier.emphasis === 'recommended'
                return (
                  <th
                    key={tier.id}
                    scope="col"
                    aria-label={tier.name}
                    className={`w-[16.5%] px-3 pb-5 pt-4 text-center align-top ${
                      isRecommended
                        ? 'rounded-t-[16px] border-x border-t border-[color-mix(in_oklab,var(--v2-accent)_32%,var(--v2-rule))] bg-[var(--v2-sheet)]'
                        : ''
                    }`}
                  >
                    <div className="flex flex-col items-center gap-1">
                      <span className="text-[16px] font-semibold text-[var(--v2-ink)]">
                        {tier.name}
                      </span>
                      <span className="text-[13px] font-normal text-[var(--v2-ink-soft)]">
                        {planSubPrice(tier, cadence)}
                      </span>
                      <div className="mt-2.5">
                        {!tier.checkoutPlanId ? (
                          <Link
                            to="/download"
                            onClick={() =>
                              trackLandingEvent(
                                'landing_pricing_cta_click',
                                pricingTarget(tier.id, cadence)
                              )
                            }
                            className="v2-btn v2-btn-ghost v2-btn-sm"
                          >
                            {tier.cta}
                          </Link>
                        ) : (
                          <button
                            type="button"
                            disabled={!PURCHASES_ENABLED}
                            onClick={() => onCheckout(tier)}
                            className={`v2-btn v2-btn-sm ${
                              isRecommended ? 'v2-btn-primary' : 'v2-btn-ghost'
                            }`}
                          >
                            {PURCHASES_ENABLED ? tier.cta : CHECKOUT_RELEASE_TIMING}
                          </button>
                        )}
                      </div>
                    </div>
                  </th>
                )
              })}
            </tr>
          </thead>

          <tbody>
            {V2_MATRIX_SECTIONS.map((section, sectionIdx) => {
              const isLastSection = sectionIdx === V2_MATRIX_SECTIONS.length - 1
              return (
                <Fragment key={section.title}>
                  <tr>
                    <th
                      colSpan={plans.length + 1}
                      className="border-b border-[var(--v2-rule)] pb-2.5 ps-3 pt-7 text-start text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]"
                    >
                      {section.title}
                    </th>
                  </tr>
                  {section.rows.map((row, rowIdx) => {
                    const isVeryLastRow = isLastSection && rowIdx === section.rows.length - 1
                    return (
                      <tr
                        key={row.feature}
                        className="border-b border-[var(--v2-rule)] last:border-b-0"
                      >
                        <td className="py-3.5 pe-4 ps-3 text-start text-[14.5px] leading-5 text-[var(--v2-ink)]">
                          {row.feature}
                        </td>
                        {plans.map(({ planId, tier }) => {
                          const isRecommended = tier.emphasis === 'recommended'
                          return (
                            <td
                              key={tier.id}
                              className={`px-3 py-3.5 text-center ${
                                isRecommended
                                  ? `border-x border-[color-mix(in_oklab,var(--v2-accent)_22%,var(--v2-rule))] bg-[var(--v2-sheet)] ${
                                      isVeryLastRow ? 'rounded-b-[16px] border-b' : ''
                                    }`
                                  : ''
                              }`}
                            >
                              <MatrixCellValue value={row[planId]} />
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </RailChapter>
  )
}
