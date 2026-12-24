import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { ExternalLink, RotateCcw } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { PRICING_FAQ_ITEMS, type SyncPlanTier } from '@/lib/constants'
import {
  buildMemryBillingCompleteUrl,
  openPaddlePaymentLink,
  type PaddleCheckoutCadence
} from '@/lib/paddle-checkout'
import { trackLandingEvent } from '@/lib/analytics'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { V2EyebrowBadge, V2PageHero, V2TwoColFaq } from '@/v2/components/V2InnerPrimitives'
import { V2FinalCta } from '@/v2/components/V2ClosingSections'
import { PricingCadenceToggle, PricingTierCards } from '@/v2/pages/pricing/PricingTierCards'
import {
  PURCHASES_ENABLED,
  pricingTarget,
  type PricingCadence
} from '@/v2/pages/pricing/pricing-helpers'
import { PricingLimitMatrix } from '@/v2/pages/pricing/PricingLimitMatrix'
import {
  PricingBelieverSection,
  PricingStopPayingSection
} from '@/v2/pages/pricing/PricingStopPayingAndBeliever'

type CheckoutNotice =
  | { type: 'success'; transactionId: string | null }
  | { type: 'pending'; transactionId: string | null }
  | { type: 'failed' }
  | { type: 'canceled' }

type CheckoutState = {
  error: string | null
  notice: CheckoutNotice | null
}

function getCheckoutCadence(tier: SyncPlanTier, cadence: PricingCadence): PaddleCheckoutCadence {
  return tier.id === 'believer' ? 'lifetime' : cadence
}

export function PricingPage() {
  const navigate = useNavigate()
  const [cadence, setCadence] = useState<PricingCadence>('annual')
  const [checkout] = useState<CheckoutState>(() => {
    if (typeof window === 'undefined') {
      return { error: null, notice: null }
    }
    const params = new URLSearchParams(window.location.search)
    if (params.get('checkout') === 'success') {
      return {
        error: null,
        notice: { type: 'success', transactionId: params.get('transactionId') }
      }
    }
    return { error: null, notice: null }
  })

  useEffect(() => {
    openPaddlePaymentLink(window.location.search)
  }, [])

  const handleCheckout = (tier: SyncPlanTier) => {
    if (!PURCHASES_ENABLED || !tier.checkoutPlanId) return

    const checkoutCadence = getCheckoutCadence(tier, cadence)
    trackLandingEvent('landing_pricing_cta_click', pricingTarget(tier.id, checkoutCadence))
    const params = new URLSearchParams({ plan: tier.checkoutPlanId, cadence: checkoutCadence })
    void navigate(`/checkout?${params.toString()}`)
  }

  return (
    <>
      <PageHead page="pricing" />
      <V2PageShell>
        <V2PageHero
          badge={
            <V2EyebrowBadge
              tone="warm"
              icon={<RotateCcw className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />}
            >
              14-day refund on every plan
            </V2EyebrowBadge>
          }
          line1="Pay for sync."
          line2="Never for your notes."
          subtitle="memrynote is free on your device, with no account. Sync is end-to-end encrypted, works on every device you own, and starts at $4 a month."
          actions={<PricingCadenceToggle cadence={cadence} onChange={setCadence} />}
        >
          <CheckoutNoticeBanner notice={checkout.notice} />
          <PricingTierCards
            cadence={cadence}
            checkoutError={checkout.error}
            onCheckout={handleCheckout}
          />
        </V2PageHero>

        <PricingLimitMatrix cadence={cadence} onCheckout={handleCheckout} />
        <PricingStopPayingSection />
        <PricingBelieverSection onCheckout={handleCheckout} />

        <V2TwoColFaq
          id="billing-faq"
          eyebrow="Billing"
          title="Billing questions."
          subtitle="Something else? Email billing@memrynote.com. A person answers."
          items={PRICING_FAQ_ITEMS}
          moreLink={{ label: 'Read all FAQs', to: '/faq' }}
        />

        <V2FinalCta
          location="pricing-final"
          line1="Close the other tabs."
          line2="Keep one calm place."
          customSecondary={{ to: '/security', label: 'Read the security architecture' }}
          footnote="All prices in USD. Paddle is the merchant of record."
        />
      </V2PageShell>
    </>
  )
}

function CheckoutNoticeBanner({ notice }: { notice: CheckoutNotice | null }) {
  if (!notice) return null

  const title =
    notice.type === 'success'
      ? 'Purchase complete'
      : notice.type === 'pending'
        ? 'Activation pending'
        : notice.type === 'failed'
          ? 'Payment failed'
          : 'Checkout canceled'

  const body =
    notice.type === 'success'
      ? 'Memrynote will activate hosted sync after Paddle confirms the transaction.'
      : notice.type === 'pending'
        ? 'Paddle is confirming the purchase. If Memrynote is open, refresh billing in Account.'
        : notice.type === 'failed'
          ? 'The payment was not completed. You can try again from Memrynote when ready.'
          : 'No charge was made. Start again from Memrynote when you are ready.'

  const toneClass =
    notice.type === 'failed'
      ? 'border-[var(--v2-badge-warm-border)] bg-[var(--v2-badge-warm-bg)] text-[var(--v2-badge-warm-fg)]'
      : notice.type === 'canceled'
        ? 'border-[var(--v2-rule-strong)] bg-[var(--v2-tile)] text-[var(--v2-ink)]'
        : 'border-[color-mix(in_oklab,var(--v2-green)_35%,transparent)] bg-[var(--v2-badge-sage-bg)] text-[var(--v2-badge-sage-fg)]'

  const transactionId =
    notice.type === 'success' || notice.type === 'pending' ? notice.transactionId : null
  const openMemryUrl = transactionId ? buildMemryBillingCompleteUrl(transactionId) : 'memry://'

  return (
    <div
      role={notice.type === 'failed' ? 'alert' : 'status'}
      className={`mx-auto mb-8 flex w-full max-w-[780px] flex-col gap-4 rounded-[18px] border px-5 py-4 text-start sm:flex-row sm:items-center sm:justify-between ${toneClass}`}
    >
      <div>
        <p className="text-[12px] font-semibold uppercase tracking-[0.08em]">{title}</p>
        <p className="mt-1 text-[14px] leading-5 text-[var(--v2-ink)]">{body}</p>
      </div>
      {(notice.type === 'success' || notice.type === 'pending') && (
        <a href={openMemryUrl} className="v2-btn v2-btn-primary v2-btn-sm shrink-0">
          <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Open Memrynote</span>
        </a>
      )}
    </div>
  )
}
