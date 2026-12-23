import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { AlertCircle, ChevronLeft, Loader2, Lock } from 'lucide-react'
import { PageHead } from '@/components/shared/PageHead'
import { parseCheckoutToken } from '@/lib/checkout-summary'
import { useAuth } from '@/contexts/use-auth'
import type { CheckoutPlanId } from '@/lib/constants'
import {
  parseCheckoutCadence,
  parseCheckoutPlan,
  type PaddleCheckoutCadence
} from '@/lib/paddle-checkout'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { MemryMark } from '@/v2/components/V2Primitives'
import { V2CheckoutPanel } from '@/v2/pages/checkout/V2CheckoutPanel'

export function CheckoutPage() {
  const { ready, isSignedIn, api } = useAuth()
  const [params] = useSearchParams()
  const initialPlan = parseCheckoutPlan(params.get('plan'))
  const initialCadence = parseCheckoutCadence(params.get('cadence'))

  // Desktop opens /checkout#token=<checkoutToken>. Web pricing has no hash token
  // and mints one from the signed-in session instead.
  const [hashToken] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : parseCheckoutToken(window.location.hash)
  )
  const [webToken, setWebToken] = useState<string | null>(null)
  const [minting, setMinting] = useState(false)
  const [mintError, setMintError] = useState<string | null>(null)

  const mintToken = useCallback(async () => {
    setMinting(true)
    setMintError(null)
    try {
      const res = await api.authedJson<{ checkoutToken: string }>('/auth/checkout-token', {
        method: 'POST'
      })
      setWebToken(res.checkoutToken)
    } catch {
      setMintError('Could not start checkout. Please try again.')
    } finally {
      setMinting(false)
    }
  }, [api])

  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-event-handler -- mints a checkout token once the session is ready; there is no user event to hang it on
    if (hashToken || !ready || !isSignedIn || webToken || minting || mintError) return
    // oxlint-disable-next-line react/set-state-in-effect -- mints a checkout token from the session on mount; the effect synchronizes with the API
    void mintToken()
  }, [hashToken, ready, isSignedIn, webToken, minting, mintError, mintToken])

  return (
    <>
      <PageHead page="pricing" />
      <V2PageShell showFooter={false} customNav={<CheckoutSlimNav />}>
        <div className="flex flex-1 flex-col justify-center px-4 py-10 sm:px-8 sm:py-16 lg:px-12 lg:py-20">
          <CheckoutContent
            hashToken={hashToken}
            ready={ready}
            isSignedIn={isSignedIn}
            search={params.toString()}
            webToken={webToken}
            mintError={mintError}
            onRetry={() => void mintToken()}
            initialPlan={initialPlan}
            initialCadence={initialCadence}
          />
        </div>
      </V2PageShell>
    </>
  )
}

function CheckoutSlimNav() {
  return (
    <header className="sticky top-0 z-50 w-full border-b border-[var(--v2-rule)] bg-[color-mix(in_oklab,var(--v2-paper)_84%,transparent)] backdrop-blur-xl">
      <div className="mx-auto flex h-14 w-full max-w-[1176px] items-center justify-between px-4 sm:px-6">
        <Link
          to="/"
          className="inline-flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <MemryMark width={22} height={18} />
          <span className="text-[16px] font-semibold leading-none tracking-[-0.02em] text-[var(--v2-ink)]">
            memrynote
          </span>
        </Link>

        <Link
          to="/pricing"
          className="inline-flex items-center gap-1.5 rounded-md text-[14px] font-medium text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
        >
          <ChevronLeft className="size-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
          <span className="hidden sm:inline">Back to pricing</span>
          <span className="sm:hidden">Pricing</span>
        </Link>
      </div>
    </header>
  )
}

function CheckoutContent({
  hashToken,
  ready,
  isSignedIn,
  search,
  webToken,
  mintError,
  onRetry,
  initialPlan,
  initialCadence
}: {
  hashToken: string | null
  ready: boolean
  isSignedIn: boolean
  search: string
  webToken: string | null
  mintError: string | null
  onRetry: () => void
  initialPlan?: CheckoutPlanId
  initialCadence?: PaddleCheckoutCadence
}) {
  // Desktop-minted token path (unchanged).
  if (hashToken) {
    return (
      <V2CheckoutPanel
        token={hashToken}
        initialPlan={initialPlan}
        initialCadence={initialCadence}
      />
    )
  }

  if (!ready) return null // avoid SSR/first-paint flash

  if (!isSignedIn) {
    const next = search ? `/checkout?${search}` : '/checkout'
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }

  if (mintError) {
    return (
      <CheckoutStateCard>
        <AlertCircle
          className="size-7 text-[var(--v2-accent-warm)]"
          strokeWidth={2}
          aria-hidden="true"
        />
        <h1 className="text-[18px] font-semibold text-[var(--v2-ink)]">
          Could not start checkout.
        </h1>
        <p className="text-[14px] leading-5 text-[var(--v2-ink-soft)]">
          Please try again. Nothing was charged.
        </p>
        <button type="button" onClick={onRetry} className="v2-btn v2-btn-primary mt-2">
          Try again
        </button>
      </CheckoutStateCard>
    )
  }

  if (!webToken) {
    return (
      <CheckoutStateCard>
        <Loader2
          className="size-6 animate-spin text-[var(--v2-ink)]"
          strokeWidth={2.2}
          aria-hidden="true"
        />
        <p className="text-[17px] font-semibold text-[var(--v2-ink)]">Preparing checkout…</p>
      </CheckoutStateCard>
    )
  }

  return (
    <V2CheckoutPanel token={webToken} initialPlan={initialPlan} initialCadence={initialCadence} />
  )
}

function CheckoutStateCard({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-[380px] flex-col items-center gap-3 rounded-[24px] bg-[var(--v2-tile)] px-7 py-10 text-center">
      {children}
    </div>
  )
}

export function CheckoutNoTokenNotice() {
  return (
    <CheckoutStateCard>
      <span className="flex size-11 items-center justify-center rounded-full bg-[var(--v2-badge-peach-bg)] text-[var(--v2-badge-peach-fg)]">
        <Lock className="size-5" strokeWidth={2} aria-hidden="true" />
      </span>
      <h1 className="text-[19px] font-semibold text-[var(--v2-ink)]">Open Memrynote to upgrade</h1>
      <p className="text-[14px] leading-5.5 text-[var(--v2-ink-soft)]">
        Start checkout from{' '}
        <strong className="font-medium text-[var(--v2-ink)]">Settings → Account</strong> in the
        Memrynote desktop app so we can link the purchase to your account.
      </p>
      <Link to="/download" className="v2-btn v2-btn-primary mt-2 w-full">
        Download Memrynote
      </Link>
    </CheckoutStateCard>
  )
}
