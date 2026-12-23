import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Check, CheckCircle2, ExternalLink, Lock } from 'lucide-react'
import { SYNC_PLAN_TIERS, type CheckoutPlanId, type SyncPlanTier } from '@/lib/constants'
import {
  buildMemryBillingCompleteUrl,
  openPaddleCheckout,
  type PaddleCheckoutCadence
} from '@/lib/paddle-checkout'
import { getCheckoutSummary, normalizeCadenceForPlan } from '@/lib/checkout-summary'
import { MemryMark } from '@/v2/components/V2Primitives'

const PURCHASABLE_TIERS = SYNC_PLAN_TIERS.filter(
  (tier): tier is SyncPlanTier & { checkoutPlanId: CheckoutPlanId } => Boolean(tier.checkoutPlanId)
)

const PLAN_SHORT_SUBTITLE: Record<CheckoutPlanId, string> = {
  plus: 'One vault, everywhere. 1 GB.',
  pro: 'Room for serious work. 10 GB.',
  believer: 'Pay once. 50 GB, unlimited vaults.'
}

type CheckoutStatus = 'idle' | 'starting' | 'pending' | 'success' | 'failed' | 'canceled'

function formatPrice(amount: number) {
  return Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`
}

function cadenceSuffix(label: 'Monthly' | 'Yearly' | 'One-time') {
  return label === 'Monthly' ? '/ mo' : label === 'Yearly' ? '/ yr' : 'once'
}

export interface V2CheckoutPanelProps {
  readonly token: string
  readonly initialPlan?: CheckoutPlanId
  readonly initialCadence?: PaddleCheckoutCadence
}

export function V2CheckoutPanel({
  token,
  initialPlan = 'pro',
  initialCadence = 'annual'
}: V2CheckoutPanelProps) {
  const [plan, setPlan] = useState<CheckoutPlanId>(initialPlan)
  const [billingCadence, setBillingCadence] = useState<'monthly' | 'annual'>(() =>
    initialCadence === 'monthly' ? 'monthly' : 'annual'
  )
  const [status, setStatus] = useState<CheckoutStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [completedTxnId, setCompletedTxnId] = useState<string | null>(null)
  const completedRef = useRef(false)

  const effectiveCadence = normalizeCadenceForPlan(plan, billingCadence)
  const summary = useMemo(
    () => getCheckoutSummary(plan, effectiveCadence),
    [plan, effectiveCadence]
  )
  const selectedTier = useMemo(
    () => PURCHASABLE_TIERS.find((t) => t.checkoutPlanId === plan) ?? PURCHASABLE_TIERS[1],
    [plan]
  )

  const proceed = async () => {
    setStatus('starting')
    setError(null)
    completedRef.current = false
    try {
      const checkout = await openPaddleCheckout(plan, effectiveCadence, token, (event) => {
        const eventName: string | undefined = event.name
        if (eventName === 'checkout.completed') {
          completedRef.current = true
          setStatus('success')
        } else if (eventName === 'checkout.closed' && !completedRef.current) {
          setStatus('canceled')
        } else if (eventName === 'checkout.payment.failed') {
          setStatus('failed')
        }
      })
      if (checkout.transactionId) {
        setCompletedTxnId(checkout.transactionId)
      }
      setStatus((prev) => (prev === 'starting' ? 'pending' : prev))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start checkout')
      setStatus('idle')
    }
  }

  if (status === 'success') {
    const openUrl = completedTxnId ? buildMemryBillingCompleteUrl(completedTxnId) : 'memry://'
    return (
      <div className="mx-auto flex w-full max-w-[440px] flex-col items-center rounded-[28px] bg-[var(--v2-tile)] px-8 py-12 text-center">
        <span className="flex size-11 items-center justify-center rounded-full bg-[var(--v2-green)] text-white">
          <CheckCircle2 className="size-6" strokeWidth={2.2} aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-[22px] font-semibold tracking-[-0.02em] text-[var(--v2-ink)]">
          Payment complete.
        </h1>
        <p className="mt-2 text-[14.5px] leading-5.5 text-[var(--v2-ink-soft)]">
          Return to memrynote to finish activation.
        </p>
        <a href={openUrl} className="v2-btn v2-btn-primary mt-6">
          <ExternalLink className="size-4 shrink-0" aria-hidden="true" />
          <span>Open memrynote</span>
        </a>
      </div>
    )
  }

  const isBusy = status === 'starting' || status === 'pending'
  const recurring = summary ? summary.billingFrequencyLabel !== 'One-time' : false

  return (
    <div className="mx-auto grid w-full max-w-[1030px] grid-cols-1 items-start gap-8 lg:grid-cols-[540px_1fr] lg:gap-12">
      {/* Left panel: plan & cadence selector + total + CTA */}
      <section className="flex flex-col rounded-[28px] bg-[var(--v2-tile)] px-5 pb-7 pt-7 text-start sm:px-8 sm:pt-9">
        <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
          memrynote · sync
        </p>
        <h1 className="mt-2.5 text-[clamp(1.75rem,3.5vw,2.5rem)] font-semibold leading-[1.08] tracking-[-0.035em] text-[var(--v2-ink)]">
          Choose your plan
        </h1>
        <p className="mt-2 text-[15px] leading-6 text-[var(--v2-ink-soft)] sm:text-[16px]">
          End-to-end encrypted. Cancel anytime, refund within 14 days.
        </p>

        {/* Cadence toggle */}
        <div
          role="tablist"
          aria-label="Billing frequency"
          className="mt-6 inline-flex w-fit items-center gap-0.5 rounded-[12px] bg-[color-mix(in_oklab,var(--v2-ink)_6%,var(--v2-tile))] p-1"
        >
          {(['monthly', 'annual'] as const).map((option) => {
            const active = billingCadence === option
            return (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setBillingCadence(option)}
                className={`inline-flex h-8.5 cursor-pointer items-center gap-2 rounded-[9px] text-[14px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  option === 'annual' ? 'ps-4 pe-3' : 'px-4'
                } ${
                  active
                    ? 'bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-[0_1px_2px_rgb(20_18_16/0.08)]'
                    : 'text-[var(--v2-ink-soft)] hover:text-[var(--v2-ink)]'
                }`}
              >
                <span>{option === 'annual' ? 'Yearly' : 'Monthly'}</span>
                {option === 'annual' && (
                  <span className="text-[12px] font-semibold text-[var(--v2-badge-sage-fg)]">
                    −20%
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* Plan radio options */}
        <div role="radiogroup" aria-label="Plan" className="mt-4 flex flex-col gap-2">
          {PURCHASABLE_TIERS.map((tier) => {
            const id = tier.checkoutPlanId
            const selected = plan === id
            const rowSummary = getCheckoutSummary(id, normalizeCadenceForPlan(id, billingCadence))
            const badgeLabel = id === 'pro' ? 'Most popular' : id === 'believer' ? 'Founding' : null

            return (
              <button
                key={id}
                type="button"
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA radio card matching CheckoutPanel contract
                role="radio"
                aria-checked={selected}
                onClick={() => setPlan(id)}
                className={`flex w-full cursor-pointer items-center gap-3.5 rounded-[14px] bg-[var(--v2-sheet)] px-4.5 py-4 text-start transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] ${
                  selected
                    ? 'border-[1.5px] border-[var(--v2-ink)] shadow-[0_8px_20px_-12px_rgb(20_18_16/0.25)]'
                    : 'border border-[var(--v2-rule)] hover:border-[var(--v2-rule-strong)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`size-4.5 shrink-0 rounded-full transition-all ${
                    selected
                      ? 'border-[5.5px] border-[var(--v2-ink)] bg-[var(--v2-sheet)]'
                      : 'border-[1.5px] border-[var(--v2-rule-strong)]'
                  }`}
                />

                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[16px] font-semibold leading-5 text-[var(--v2-ink)]">
                      {tier.name}
                    </span>
                    {badgeLabel && (
                      <span className="inline-flex h-5 items-center rounded-[6px] bg-[var(--v2-badge-peach-bg)] px-1.75 text-[11.5px] font-semibold leading-none text-[var(--v2-badge-peach-fg)]">
                        {badgeLabel}
                      </span>
                    )}
                  </span>
                  <span className="text-[13.5px] leading-4.5 text-[var(--v2-ink-soft)]">
                    {PLAN_SHORT_SUBTITLE[id]}
                  </span>
                </span>

                {rowSummary && (
                  <span className="flex shrink-0 items-baseline gap-0.75 text-end">
                    <span className="text-[20px] font-semibold leading-6 tracking-[-0.02em] tabular-nums text-[var(--v2-ink)]">
                      {formatPrice(rowSummary.amount)}
                    </span>
                    <span className="text-[13px] leading-4 text-[var(--v2-ink-soft)]">
                      {cadenceSuffix(rowSummary.billingFrequencyLabel)}
                    </span>
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* Total due today */}
        {summary && (
          <div className="mt-6 flex flex-col gap-2 border-t border-[var(--v2-rule-strong)] pt-5">
            <span className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[var(--v2-ink-faint)]">
              Total due today
            </span>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[14.5px] leading-5 text-[var(--v2-ink-soft)]">
                {summary.lineItemLabel}
                {recurring && ` · renews ${summary.billingFrequencyLabel.toLowerCase()}`}
              </span>
              <span className="text-[24px] font-semibold leading-7.5 tracking-[-0.02em] tabular-nums text-[var(--v2-ink)]">
                {formatPrice(summary.amount)}{' '}
                <span className="text-[13px] font-normal text-[var(--v2-ink-soft)]">
                  {summary.currency}
                </span>
              </span>
            </div>
          </div>
        )}

        {status === 'canceled' && (
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- live status announcement
          <p role="status" className="mt-4 text-[13.5px] text-[var(--v2-ink-soft)]">
            Checkout canceled. Nothing was charged.
          </p>
        )}
        {status === 'failed' && (
          <p role="alert" className="mt-4 text-[13.5px] text-[var(--v2-accent-warm)]">
            Payment failed. Please try again.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-4 text-[13.5px] text-[var(--v2-accent-warm)]">
            {error}
          </p>
        )}

        <button
          type="button"
          disabled={isBusy || !summary}
          onClick={() => void proceed()}
          className="mt-5.5 inline-flex h-13.5 w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] bg-[var(--v2-ink)] px-5 text-[16px] font-medium text-[var(--v2-paper)] shadow-[0_12px_28px_-12px_rgb(255_103_26/0.55)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <Lock className="size-4 shrink-0" strokeWidth={2.2} aria-hidden="true" />
          <span>{isBusy ? 'Opening…' : 'Proceed to payment'}</span>
        </button>

        <p className="mt-4 text-center text-[13px] leading-4.5 text-[var(--v2-ink-soft)]">
          Secured by Paddle · Tax by location · 14-day refund
        </p>
        <p className="mt-1 text-center text-[13px] leading-4.5 text-[var(--v2-ink-soft)]">
          Need help?{' '}
          <a
            href="mailto:billing@memrynote.com"
            className="text-[var(--v2-accent-warm)] underline-offset-2 hover:underline"
          >
            Contact us
          </a>{' '}
          ·{' '}
          <Link
            to="/refund"
            className="text-[var(--v2-accent-warm)] underline-offset-2 hover:underline"
          >
            Refund policy
          </Link>
        </p>
      </section>

      {/* Right column: dynamic summary card, included features, zero-knowledge guarantee */}
      <CheckoutSummarySidebar tier={selectedTier} plan={plan} cadence={effectiveCadence} />
    </div>
  )
}

function CheckoutSummarySidebar({
  tier,
  plan,
  cadence
}: {
  tier: SyncPlanTier
  plan: CheckoutPlanId
  cadence: PaddleCheckoutCadence
}) {
  const isBeliever = plan === 'believer'
  const isAnnual = cadence === 'annual'

  const displayAmount = isBeliever
    ? tier.lifetimePrice
    : isAnnual
      ? tier.annualMonthlyEquivalent
      : tier.monthlyPrice

  const priceSuffix = isBeliever
    ? 'paid once, lifetime'
    : isAnnual
      ? '/ month, billed yearly'
      : '/ month, billed monthly'

  const billingSubnote = isBeliever
    ? 'One-time payment · all future features'
    : isAnnual
      ? `Billed $${tier.annualPrice} yearly · save 20%`
      : `Billed $${tier.monthlyPrice} monthly · cancel anytime`

  const features = tier.features[0]?.startsWith('Everything in')
    ? tier.features.slice(1)
    : tier.features

  return (
    <aside aria-label="Selected plan summary" className="flex flex-col gap-8 text-start lg:pt-8">
      {/* Tilted dynamic visual plan card */}
      <div className="flex justify-center py-2 lg:py-4">
        <div
          className={`flex min-h-[240px] w-full max-w-[400px] flex-col justify-between gap-6 rounded-[20px] px-6.5 py-6 transition-transform duration-300 lg:-rotate-3 lg:hover:rotate-0 ${
            isBeliever
              ? 'border border-white/15 bg-[#141210] text-[#F2EDE6] shadow-[0_30px_50px_-18px_rgb(0_0_0/0.45)]'
              : 'border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow-lift)]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <MemryMark width={22} height={18} />
              <span className="text-[16px] font-semibold tracking-[-0.02em]">memrynote</span>
            </span>
            <span
              className={`inline-flex h-6 items-center rounded-full border px-2.5 text-[12px] font-semibold ${
                isBeliever
                  ? 'border-[#FFB38A]/30 bg-[#2A2420] text-[#FFB38A]'
                  : 'border-[var(--v2-rule-strong)] text-[var(--v2-ink)]'
              }`}
            >
              {tier.name}
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-[52px] font-semibold leading-none tracking-[-0.045em] tabular-nums sm:text-[60px]">
                ${displayAmount}
              </span>
              <span
                className={`text-[15px] ${isBeliever ? 'text-[#9C958D]' : 'text-[var(--v2-ink-soft)]'}`}
              >
                {priceSuffix}
              </span>
            </div>
            <span
              className={`text-[12.5px] ${
                isBeliever
                  ? 'text-[#FFB38A]'
                  : isAnnual
                    ? 'text-[var(--v2-accent-warm)]'
                    : 'text-[var(--v2-ink-faint)]'
              }`}
            >
              {billingSubnote}
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <div
              className={`v2-font-mono flex flex-wrap gap-1.5 text-[12px] ${
                isBeliever ? 'text-[#D6CFC6]' : 'text-[var(--v2-ink-soft)]'
              }`}
            >
              <span>maple</span>
              <span>river</span>
              <span>ninety</span>
              <span>lantern</span>
              <span className="opacity-40">·····</span>
              <span className="opacity-40">·····</span>
            </div>
            <span
              className={`text-[12px] ${isBeliever ? 'text-[#8E877F]' : 'text-[var(--v2-ink-faint)]'}`}
            >
              Recovery phrase · only you hold it
            </span>
          </div>
        </div>
      </div>

      {/* Dynamic feature checklist */}
      <div className="flex flex-col gap-3 lg:ps-4">
        <p className="text-[12.5px] font-semibold uppercase tracking-[0.06em] text-[var(--v2-ink-faint)]">
          What {tier.name} adds to your free app
        </p>
        <p className="text-[14px] leading-5 text-[var(--v2-ink-soft)]">{tier.tagline}</p>
        <ul className="mt-1 flex flex-col gap-2.5">
          {features.map((feature) => (
            <li
              key={feature}
              className="flex items-start gap-2.5 text-[15px] leading-5.5 text-[var(--v2-ink)]"
            >
              <Check
                className="mt-1 size-4 shrink-0 text-[var(--v2-green)]"
                strokeWidth={2.5}
                aria-hidden="true"
              />
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Zero-knowledge guarantee */}
      <div className="flex items-start gap-3 rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-4.5 py-4 lg:ms-4">
        <Lock
          className="mt-0.5 size-4.5 shrink-0 text-[var(--v2-badge-sky-fg)]"
          strokeWidth={2}
          aria-hidden="true"
        />
        <p className="text-[14px] leading-5.5 text-[var(--v2-ink-soft)]">
          Paying never touches your keys. Your recovery phrase stays on your devices, and we can’t
          read your notes on any plan.
        </p>
      </div>
    </aside>
  )
}
