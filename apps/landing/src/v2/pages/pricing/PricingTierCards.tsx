import { Link } from 'react-router'
import { Check, Lock, Monitor } from 'lucide-react'
import {
  CHECKOUT_RELEASE_TIMING,
  SYNC_PLAN_TIERS,
  type SyncPlanId,
  type SyncPlanTier
} from '@/lib/constants'
import { trackLandingEvent } from '@/lib/analytics'
import { PURCHASES_ENABLED, pricingTarget, type PricingCadence } from './pricing-helpers'

const STORAGE_LABEL: Record<SyncPlanId, string> = {
  free: 'Local only, no cloud',
  plus: '1 GB encrypted cloud',
  pro: '10 GB encrypted cloud',
  believer: '50 GB encrypted cloud'
}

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
      className="inline-flex items-center gap-0.5 rounded-[12px] bg-[var(--v2-tile)] p-1"
    >
      {(['monthly', 'annual'] as const).map((option) => {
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
            className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-[9px] text-[15px] font-medium leading-none transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
              option === 'annual' ? 'ps-4 pe-3' : 'px-4'
            } ${
              active
                ? 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-[0_1px_2px_rgb(20_18_16/0.08),0_4px_12px_-6px_rgb(20_18_16/0.18)]'
                : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
            }`}
          >
            <span>{option === 'annual' ? 'Yearly' : 'Monthly'}</span>
            {option === 'annual' && (
              <span className="inline-flex h-5 items-center rounded-[6px] bg-[var(--v2-badge-sage-bg)] px-1.5 text-[12px] font-semibold text-[var(--v2-badge-sage-fg)]">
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
      <div className="mx-auto mt-10 grid w-full max-w-[1080px] grid-cols-1 gap-3 sm:mt-12 md:grid-cols-2 lg:grid-cols-4">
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

      <p className="mt-6 text-center text-[13.5px] leading-5 text-[var(--v2-ink-soft)]">
        Prices in USD · Cancel anytime · Tax by location · Paddle is the merchant of record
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
  const isFounding = tier.emphasis === 'founding'
  const isRecommended = tier.emphasis === 'recommended'
  const isCheckoutEnabled = PURCHASES_ENABLED && Boolean(tier.checkoutPlanId)
  const isCheckoutUnavailable = !PURCHASES_ENABLED && Boolean(tier.checkoutPlanId)

  const baseline = tier.features[0]?.startsWith('Everything in') ? tier.features[0] : null
  const features = baseline ? tier.features.slice(1) : tier.features

  const cardSurface = isFounding
    ? 'bg-[#141210] text-[#F2EDE6] border border-white/10'
    : isRecommended
      ? 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] border border-[color-mix(in_oklab,var(--v2-accent)_32%,var(--v2-rule))] shadow-[0_1px_2px_rgb(20_18_16/0.06),0_24px_48px_-24px_rgb(179_60_0/0.28)]'
      : 'bg-[var(--v2-tile)] text-[var(--v2-ink)] border border-transparent'

  const ctaBase =
    'inline-flex h-11 w-full cursor-pointer items-center justify-center rounded-[11px] px-4 text-[15px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2'

  const ctaTone = isFounding
    ? 'bg-[#F2EDE6] text-[#141210] hover:bg-white'
    : isRecommended
      ? 'bg-[var(--v2-ink)] text-[var(--v2-paper)] hover:opacity-90'
      : 'border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-[var(--v2-ink)] hover:bg-[var(--v2-paper)]'

  return (
    <article
      className={`relative flex h-full flex-col overflow-hidden rounded-[24px] px-6 pb-7 pt-6.5 text-start ${cardSurface}`}
    >
      {isRecommended && (
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-[var(--v2-accent)]" />
      )}

      <header>
        <div className="flex min-h-6 items-center justify-between gap-2">
          <h2
            className={`text-[18px] font-semibold leading-5.5 tracking-[-0.015em] ${
              isFounding ? 'text-[#F2EDE6]' : 'text-[var(--v2-ink)]'
            }`}
          >
            {tier.name}
          </h2>
          {tier.ribbon && (
            <span
              className={`inline-flex h-5.5 items-center rounded-[7px] px-2 text-[11.5px] font-semibold leading-none ${
                isFounding
                  ? 'bg-[#2A2420] text-[#FFB38A]'
                  : 'bg-[var(--v2-badge-peach-bg)] text-[var(--v2-badge-peach-fg)]'
              }`}
            >
              {tier.ribbon}
            </span>
          )}
        </div>
        <p
          className={`mt-1.5 min-h-[2.5rem] text-[14px] leading-5 ${
            isFounding ? 'text-[#9C958D]' : 'text-[var(--v2-ink-soft)]'
          }`}
        >
          {tier.tagline}
        </p>
      </header>

      <div className="mt-4">
        <TierPriceBlock tier={tier} cadence={cadence} isFounding={isFounding} />
      </div>

      <p
        className={`mt-4 flex items-center gap-1.5 text-[13.5px] font-medium leading-4.5 ${
          isFounding ? 'text-[#FFB38A]' : 'text-[var(--v2-accent-warm)]'
        }`}
      >
        {tier.id === 'free' ? (
          <Monitor className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
        ) : (
          <Lock className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
        )}
        <span>{STORAGE_LABEL[tier.id]}</span>
      </p>

      <div className="mt-5">
        {isCheckoutUnavailable ? (
          <button
            type="button"
            disabled
            aria-label={`${tier.cta} ${CHECKOUT_RELEASE_TIMING.toLowerCase()}`}
            className={`${ctaBase} ${ctaTone} cursor-not-allowed opacity-50`}
          >
            {CHECKOUT_RELEASE_TIMING}
          </button>
        ) : !isCheckoutEnabled ? (
          <Link
            to="/download"
            onClick={() =>
              trackLandingEvent('landing_pricing_cta_click', pricingTarget(tier.id, cadence))
            }
            className={`${ctaBase} ${ctaTone}`}
          >
            {tier.cta}
          </Link>
        ) : (
          <button type="button" onClick={onCheckout} className={`${ctaBase} ${ctaTone}`}>
            {tier.cta}
          </button>
        )}
      </div>

      <div
        aria-hidden="true"
        className={`mb-4.5 mt-6 h-px ${isFounding ? 'bg-[#2A2420]' : 'bg-[var(--v2-rule)]'}`}
      />

      {baseline && (
        <p
          className={`pb-2.5 text-[13px] font-semibold leading-4 ${
            isFounding ? 'text-[#9C958D]' : 'text-[var(--v2-ink-soft)]'
          }`}
        >
          {baseline}, plus:
        </p>
      )}

      <ul className="flex flex-col gap-2.25">
        {features.map((feature) => (
          <li key={feature} className="flex items-start gap-2 text-[14px] leading-5">
            <Check
              className={`mt-0.5 size-3.5 shrink-0 ${
                isFounding ? 'text-[#7FC79A]' : 'text-[var(--v2-green)]'
              }`}
              strokeWidth={2.6}
              aria-hidden="true"
            />
            <span className={isFounding ? 'text-[#D6CFC6]' : 'text-[var(--v2-ink)]'}>
              {feature}
            </span>
          </li>
        ))}
      </ul>
    </article>
  )
}

function TierPriceBlock({
  tier,
  cadence,
  isFounding
}: {
  tier: SyncPlanTier
  cadence: PricingCadence
  isFounding: boolean
}) {
  if (tier.id === 'free') {
    return (
      <div>
        <div className="flex items-baseline gap-1.5">
          <span className="text-[46px] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums text-[var(--v2-ink)]">
            $0
          </span>
          <span className="text-[15px] text-[var(--v2-ink-soft)]">forever</span>
        </div>
        <p className="mt-1.5 min-h-[1.25rem] text-[13px] leading-4.5 text-[var(--v2-ink-soft)]">
          No account required
        </p>
      </div>
    )
  }

  if (tier.lifetimePrice !== null) {
    return (
      <div>
        <div className="flex items-baseline gap-1.5">
          <span className="text-[46px] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums text-[#F2EDE6]">
            ${tier.lifetimePrice}
          </span>
          <span className="text-[15px] text-[#9C958D]">paid once</span>
        </div>
        <p className="mt-1.5 min-h-[1.25rem] text-[13px] leading-4.5 text-[#FFB38A]">
          Lifetime · all future features
        </p>
      </div>
    )
  }

  const showAnnual = cadence === 'annual'
  const displayPrice = showAnnual ? tier.annualMonthlyEquivalent : tier.monthlyPrice

  return (
    <div>
      <div className="flex items-baseline gap-1.5">
        <span
          className={`text-[46px] font-semibold leading-[1.08] tracking-[-0.04em] tabular-nums ${
            isFounding ? 'text-[#F2EDE6]' : 'text-[var(--v2-ink)]'
          }`}
        >
          ${displayPrice}
        </span>
        <span className="text-[15px] text-[var(--v2-ink-soft)]">/ month</span>
      </div>
      <p
        className={`mt-1.5 min-h-[1.25rem] text-[13px] leading-4.5 ${
          showAnnual ? 'text-[var(--v2-accent-warm)]' : 'text-[var(--v2-ink-soft)]'
        }`}
      >
        {showAnnual
          ? `Billed $${tier.annualPrice} yearly · save 20%`
          : `or $${tier.annualPrice} / yr ($${tier.annualMonthlyEquivalent}/mo yearly)`}
      </p>
    </div>
  )
}
