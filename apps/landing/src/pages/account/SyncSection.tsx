import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  CheckoutPanel,
  type CurrentSubscription,
  type PlanChangePreview,
  type PlanChangeTarget
} from '@/components/account/CheckoutPanel'
import { useAuth } from '@/contexts/use-auth'
import { parseCheckoutToken, readCheckoutTokenClaims } from '@/lib/checkout-summary'
import { parseCheckoutCadence, parseCheckoutPlan } from '@/lib/paddle-checkout'

interface BillingStatus {
  plan: 'free' | 'plus' | 'pro' | 'believer'
  cadence: 'monthly' | 'annual' | 'lifetime' | null
  status: string
}

export function SyncSection() {
  const { api } = useAuth()
  // Desktop onboarding passes the plan the user already picked there.
  const [params] = useSearchParams()
  // Desktop opens /account/sync#token=<checkoutToken>; that token already
  // scopes the purchase to the account, so no web session (or mint) is needed.
  const [hashToken] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : parseCheckoutToken(window.location.hash)
  )
  const [mintedToken, setMintedToken] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const [billing, setBilling] = useState<BillingStatus | null>(null)
  const [billingLoaded, setBillingLoaded] = useState(false)

  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-event-handler -- mints a checkout token on mount; the effect synchronizes with the API
    if (hashToken) return
    api
      .authedJson<{ checkoutToken: string }>('/auth/checkout-token', { method: 'POST' })
      .then((r) => setMintedToken(r.checkoutToken))
      .catch(() => setError(true))
  }, [api, hashToken])

  // Without this the panel is a pure first-purchase screen and would happily sell a second,
  // parallel subscription to someone who already pays.
  useEffect(() => {
    api
      .authedJson<BillingStatus>('/auth/billing')
      .then(setBilling)
      .catch(() => setBilling(null))
      .finally(() => setBillingLoaded(true))
  }, [api])

  const previewPlanChange = useCallback(
    (target: PlanChangeTarget) =>
      api.authedJson<PlanChangePreview>('/auth/billing/change-plan/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target)
      }),
    [api]
  )

  const applyPlanChange = useCallback(
    async (target: PlanChangeTarget) => {
      const next = await api.authedJson<BillingStatus>('/auth/billing/change-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target)
      })
      setBilling(next)
    },
    [api]
  )

  const token = hashToken ?? mintedToken
  const current: CurrentSubscription | null = useMemo(() => {
    if (!billing || billing.plan === 'free' || billing.status !== 'active') return null
    return { plan: billing.plan, cadence: billing.cadence }
  }, [billing])

  // Deep-linked from desktop with no web session: the signed token still says whether this
  // account pays, which is enough to refuse showing a second checkout.
  const tokenSaysSubscribed = !billing && readCheckoutTokenClaims(token)?.hasSubscription === true

  return (
    <div className="flex flex-col gap-4">
      <div className="pb-2">
        <h1 className="text-[34px] font-semibold leading-[1.1] tracking-[-0.04em] text-[var(--v2-ink)] sm:text-[40px]">
          Sync
        </h1>
      </div>

      {!token && error ? (
        <section className="rounded-[22px] bg-[var(--v2-tile)] px-5 py-5.5 sm:px-7 sm:py-6.5">
          <p role="alert" className="text-[14.5px] leading-[1.45] text-[var(--v2-word-red)]">
            Could not start checkout. Reload to try again.
          </p>
        </section>
      ) : !token || !billingLoaded ? (
        <section className="rounded-[22px] bg-[var(--v2-tile)] px-5 py-5.5 sm:px-7 sm:py-6.5">
          <p className="text-[14.5px] leading-[1.45] text-[var(--v2-ink-soft)]">Loading…</p>
        </section>
      ) : tokenSaysSubscribed ? (
        <section className="rounded-[22px] bg-[var(--v2-tile)] px-5 py-5.5 sm:px-7 sm:py-6.5">
          <p className="text-[14.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
            This account already has an active subscription. Change your plan from{' '}
            <strong className="font-medium text-[var(--v2-ink)]">Settings → Account</strong> in the
            Memrynote desktop app, or sign in here on the web to switch it.
          </p>
        </section>
      ) : (
        <section className="rounded-[22px] bg-[var(--v2-tile)] px-5 py-6 sm:px-7 sm:py-8">
          <CheckoutPanel
            token={token}
            current={current}
            onPreviewPlanChange={previewPlanChange}
            onApplyPlanChange={applyPlanChange}
            initialPlan={parseCheckoutPlan(params.get('plan'))}
            initialCadence={parseCheckoutCadence(params.get('cadence'))}
          />
        </section>
      )}
    </div>
  )
}
