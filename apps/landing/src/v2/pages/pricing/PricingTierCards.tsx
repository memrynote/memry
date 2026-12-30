import { Link } from 'react-router'
import { Check, ChevronRight } from 'lucide-react'
import { CHECKOUT_RELEASE_TIMING, SYNC_PLAN_TIERS, type SyncPlanTier } from '@/lib/constants'
import { trackLandingEvent } from '@/lib/analytics'
import { PURCHASES_ENABLED, pricingTarget, type PricingCadence } from './pricing-helpers'

export function PricingCadenceToggle({
  cadence,
  onChange
}: {
  cadence: PricingCadence
  onChange: (next: PricingCadence) => void
}) {
  return (
    <div
      role="tablist"
      aria-label="Billing cadence"
      className="inline-flex items-center gap-0.5 rounded-full border border-[color-mix(in_oklab,var(--v2-rule)_65%,transparent)] bg-[var(--v2-tile)] p-1"
    >
      {(['annual', 'monthly'] as const).map((option) => {
        const active = cadence === option
        return (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => {
              trackLandingEvent('landing_pricing_cadence_change', `pricing-cadence:${option}`)
              onChange(option)
            }}
            className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full text-[14px] font-medium leading-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
              option === 'annual' ? 'ps-4 pe-3' : 'px-4.5'
            } ${
              active
                ? 'bg-[var(--v2-surface)] text-[var(--v2-ink)] shadow-[0_1px_2px_rgb(20_18_16/0.12)]'
                : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
            }`}
          >
            <span>{option === 'annual' ? 'Yearly' : 'Monthly'}</span>
            {option === 'annual' && (
              <span className="inline-flex h-4.5 items-center rounded-full bg-[var(--v2-badge-sage-bg)] px-1.5 text-[11px] font-semibold text-[var(--v2-badge-sage-fg)]">
                −20%
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function PricingTierCards({
  cadence,
  checkoutError,
  onCheckout
}: {
  cadence: PricingCadence
  checkoutError: string | null
  onCheckout: (tier: SyncPlanTier) => void
}) {
  return (
    <div id="plans" className="w-full scroll-mt-20">
      <div className="mx-auto grid w-full max-w-[1080px] grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        {SYNC_PLAN_TIERS.map((tier) => (
          <TierCard
            key={tier.id}
            tier={tier}
            cadence={cadence}
            onCheckout={() => onCheckout(tier)}
          />
        ))}
      </div>

      {checkoutError && (
        <p
          role="alert"
          className="mx-auto mt-6 max-w-xl rounded-[14px] border border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] px-5 py-3 text-center text-[14px] text-[var(--v2-badge-warm-fg)]"
        >
          {checkoutError}
        </p>
      )}

      <p className="mt-7 text-center text-[13px] leading-5 text-[var(--v2-ink-faint)]">
        Prices in USD · 14-day refund on every plan · Cancel anytime and your local notes stay ·
        Paddle is the merchant of record
      </p>
    </div>
  )
}

function TierCard({
  tier,
  cadence,
  onCheckout
}: {
  tier: SyncPlanTier
  cadence: PricingCadence
  onCheckout: () => void
}) {
  const isRecommended = tier.emphasis === 'recommended'
  const isFounding = tier.emphasis === 'founding'
  const isCheckoutEnabled = PURCHASES_ENABLED && Boolean(tier.checkoutPlanId)
  const isCheckoutUnavailable = !PURCHASES_ENABLED && Boolean(tier.checkoutPlanId)

  const baseline = tier.features[0]?.startsWith('Everything in') ? tier.features[0] : null
  const features = baseline ? tier.features.slice(1) : tier.features

  const ctaClass =
    'inline-flex h-10.5 w-full cursor-pointer items-center justify-center gap-1 rounded-full bg-[var(--v2-ink)] px-4 text-[14px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-88 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--v2-paper)]'

  return (
    <article
      className={`flex h-full flex-col rounded-[20px] border bg-[var(--v2-paper)] px-6 pb-7 pt-6.5 text-start ${
        isRecommended
          ? 'border-[var(--v2-rule)]'
          : 'border-[color-mix(in_oklab,var(--v2-rule)_60%,transparent)]'
      }`}
    >
      <header>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[22px] font-semibold leading-7 tracking-[-0.025em] text-[var(--v2-ink)]">
            {tier.name}
          </h2>
          {isRecommended && (
            <span className="inline-flex h-5 items-center rounded-full bg-[var(--v2-badge-warm-bg)] px-2 text-[11px] font-medium text-[var(--v2-badge-warm-fg)]">
              Popular
            </span>
          )}
        </div>
        <p className="mt-1.5 min-h-[2.5rem] text-[13.5px] leading-5 text-[var(--v2-ink-soft)]">
          {tier.tagline}
        </p>
      </header>

      <div className="mt-6">
        <TierPriceBlock tier={tier} cadence={cadence} />
      </div>

      <div className="mt-5">
        {isCheckoutUnavailable ? (
          <button
            type="button"
            disabled
            aria-label={`${tier.cta} ${CHECKOUT_RELEASE_TIMING.toLowerCase()}`}
            className={`${ctaClass} cursor-not-allowed opacity-45 hover:opacity-45`}
          >
            <span>{CHECKOUT_RELEASE_TIMING}</span>
          </button>
        ) : !isCheckoutEnabled ? (
          <Link
            to="/download"
            onClick={() =>
              trackLandingEvent('landing_pricing_cta_click', pricingTarget(tier.id, cadence))
            }
            className={ctaClass}
          >
            <span>{tier.cta}</span>
            <ChevronRight className="size-3.5 shrink-0 rtl:rotate-180" aria-hidden="true" />
          </Link>
        ) : (
          <button type="button" onClick={onCheckout} className={ctaClass}>
            <span>{tier.cta}</span>
            <ChevronRight className="size-3.5 shrink-0 rtl:rotate-180" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="mt-6 flex flex-1 flex-col">
        {baseline && (
          <p className="mb-3.5 text-[13px] font-medium leading-4.5 text-[var(--v2-ink)]">
            {baseline}, and:
          </p>
        )}

        <ul className="flex flex-col gap-2.5">
          {features.map((feature) => (
            <li key={feature} className="flex items-start gap-2.5 text-[13.5px] leading-5">
              <Check
                className="mt-0.5 size-3.5 shrink-0 text-[var(--v2-ink-soft)]"
                strokeWidth={2}
                aria-hidden="true"
              />
              <span className="text-[var(--v2-ink)]">{feature}</span>
            </li>
          ))}
        </ul>

        {isFounding && (
          <p className="mt-auto pt-6 text-[12px] leading-4.5 text-[var(--v2-ink-faint)]">
            Installments available.{' '}
            <a
              href="mailto:billing@memrynote.com?subject=Believer%20installments"
              className="underline underline-offset-2 transition-colors hover:text-[var(--v2-ink)]"
            >
              Contact billing
            </a>
          </p>
        )}
      </div>
    </article>
  )
}

function TierPriceBlock({ tier, cadence }: { tier: SyncPlanTier; cadence: PricingCadence }) {
  if (tier.id === 'free') {
    return (
      <div>
        <div className="h-4.5" aria-hidden="true" />
        <div className="flex items-baseline gap-1.5">
          <span className="text-[42px] font-semibold leading-none tracking-[-0.04em] tabular-nums text-[var(--v2-ink)]">
            $0
          </span>
          <span className="text-[13.5px] text-[var(--v2-ink-soft)]">/ forever</span>
        </div>
        <p className="mt-2 min-h-[1.125rem] text-[12px] leading-4.5 text-[var(--v2-ink-faint)]">
          No account required
        </p>
      </div>
    )
  }

  if (tier.lifetimePrice !== null) {
    return (
      <div>
        <p className="h-4.5 text-[12px] leading-4.5 text-[var(--v2-ink-faint)]">One-time</p>
        <div className="flex items-baseline gap-1.5">
          <span className="text-[42px] font-semibold leading-none tracking-[-0.04em] tabular-nums text-[var(--v2-ink)]">
            ${tier.lifetimePrice}
          </span>
          <span className="text-[13.5px] text-[var(--v2-ink-soft)]">/ lifetime</span>
        </div>
        <p className="mt-2 min-h-[1.125rem] text-[12px] leading-4.5 text-[var(--v2-ink-faint)]">
          All future updates included
        </p>
      </div>
    )
  }

  const showAnnual = cadence === 'annual'
  const displayPrice = showAnnual ? tier.annualMonthlyEquivalent : tier.monthlyPrice

  return (
    <div>
      <div className="h-4.5" aria-hidden="true" />
      <div className="flex items-baseline gap-1.5">
        <span className="text-[42px] font-semibold leading-none tracking-[-0.04em] tabular-nums text-[var(--v2-ink)]">
          ${displayPrice}
        </span>
        <span className="text-[13.5px] text-[var(--v2-ink-soft)]">/ month</span>
      </div>
      <p className="mt-2 min-h-[1.125rem] text-[12px] leading-4.5 text-[var(--v2-ink-faint)]">
        {showAnnual
          ? `Billed $${tier.annualPrice} yearly`
          : `or $${tier.annualPrice}/yr billed yearly`}
      </p>
    </div>
  )
}
