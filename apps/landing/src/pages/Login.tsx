import { useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router'
import { Helmet } from 'react-helmet-async'
import { useAuth } from '@/contexts/use-auth'
import { registerWebDevice } from '@/lib/account/auth-client'
import { authErrorMessage } from '@/lib/account/auth-error'
import { SYNC_SERVER_URL, WEB_OAUTH_REDIRECT_PATH } from '@/lib/account/config'
import { OAUTH_NEXT_STORAGE_KEY, safeNextPath } from '@/lib/account/next-path'
import { trackLandingEvent } from '@/lib/analytics'
import { getCheckoutSummary, type CheckoutSummary } from '@/lib/checkout-summary'
import { parseCheckoutCadence, parseCheckoutPlan } from '@/lib/paddle-checkout'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { MemryMark } from '@/v2/components/V2Primitives'
import type { V2Theme } from '@/v2/types'

const EASE = [0.16, 1, 0.3, 1] as const

function continueWithGoogle(next: string | null) {
  sessionStorage.setItem(OAUTH_NEXT_STORAGE_KEY, next ?? '')
  const redirectUri = `${window.location.origin}${WEB_OAUTH_REDIRECT_PATH}`
  window.location.href = `${SYNC_SERVER_URL}/auth/oauth/google?redirect_uri=${encodeURIComponent(redirectUri)}`
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  )
}

function ErrorAlertIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
      <path
        d="M12 7.5v5.5M12 16.5v.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  )
}

const PRICE_SUFFIX: Record<CheckoutSummary['billingFrequencyLabel'], string> = {
  Monthly: '/ month',
  Yearly: '/ year',
  'One-time': 'one-time'
}

/** The plan a visitor picked on /pricing, read back from the `next=/checkout?plan=...` link. */
function checkoutSummaryFor(nextPath: string): CheckoutSummary | null {
  const params = new URL(nextPath, 'https://memrynote.com').searchParams
  const plan = parseCheckoutPlan(params.get('plan'))
  if (!plan) return null
  return getCheckoutSummary(plan, parseCheckoutCadence(params.get('cadence')) ?? 'annual')
}

/**
 * Shown above the sign-in form on the way to checkout. Visitors who picked a plan were
 * landing on a bare sign-in screen and leaving: it did not say what they were buying, or
 * that a first-time email creates the account.
 */
function CheckoutPlanSummary({ summary }: { summary: CheckoutSummary }) {
  return (
    <div className="mt-5 flex items-center justify-between gap-4 rounded-[12px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-4 py-3 text-sm">
      <div className="text-start">
        <p className="text-[14px] font-semibold leading-[1.3] text-[var(--v2-ink)]">
          {summary.planName}
        </p>
        <p className="mt-0.5 text-[13.5px] leading-[1.3] text-[var(--v2-ink-soft)]">
          ${summary.amount} {PRICE_SUFFIX[summary.billingFrequencyLabel]}
        </p>
      </div>
      <Link
        to="/pricing"
        className="text-[12.5px] font-medium text-[var(--v2-ink-soft)] underline decoration-[var(--v2-rule-strong)] underline-offset-2 transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
      >
        Change plan
      </Link>
    </div>
  )
}

function LoginShowcase({ theme }: { theme: V2Theme }) {
  const noteSrc = theme === 'dark' ? '/hero-v2/dark/notes.webp' : '/hero-v2/light/notes.webp'

  return (
    <aside
      aria-label="memrynote notes preview"
      className={`relative hidden flex-col justify-between overflow-hidden rounded-[24px] lg:flex ${
        theme === 'dark' ? 'border border-[var(--v2-rule)] bg-[#161B20]' : 'bg-[var(--v2-sky)]'
      }`}
    >
      <div className="flex min-h-0 flex-1 items-center overflow-hidden ps-10 pt-12 xl:ps-14 xl:pt-16">
        <div className="w-[122%] max-w-none shrink-0 overflow-hidden rounded-s-[16px] border border-e-0 border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] shadow-[0_30px_60px_-20px_rgb(20_18_16/0.34),0_1px_2px_rgb(20_18_16/0.08)]">
          <img
            src={noteSrc}
            width={1700}
            height={1050}
            alt="memrynote Notes workspace with Markdown editor, wiki-links, and properties"
            loading="eager"
            decoding="async"
            className="block h-auto w-full object-cover object-top"
          />
        </div>
      </div>

      <div className="flex max-w-[460px] flex-col gap-1.5 px-10 pb-9 pt-8">
        <p className="text-[22px] font-semibold leading-[1.28] tracking-[-0.02em] text-[var(--v2-ink)]">
          Your vault stays on your device.
        </p>
        <p
          className={`text-[15px] leading-[1.48] ${
            theme === 'dark' ? 'text-[var(--v2-ink-soft)]' : 'text-[#45525C]'
          }`}
        >
          An account is only for sync. Your notes are encrypted before they leave this computer.
        </p>
      </div>
    </aside>
  )
}

export function LoginPage() {
  const { api, storage, ready, isSignedIn, refreshSignedIn } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = params.get('next')
  const toCheckout = safeNextPath(next).startsWith('/checkout')
  const checkoutSummary = toCheckout ? checkoutSummaryFor(safeNextPath(next)) : null
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reduce = useReducedMotion()

  async function requestCode() {
    setBusy(true)
    setError(null)
    try {
      await api.publicJson('/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ email })
      })
      setStep('code')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send code')
    } finally {
      setBusy(false)
    }
  }

  async function verifyCode() {
    setBusy(true)
    setError(null)
    try {
      const res = await api.publicJson<{ setupToken: string }>('/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ email, code })
      })
      await registerWebDevice({ setupToken: res.setupToken, baseUrl: SYNC_SERVER_URL, storage })
      refreshSignedIn()
      trackLandingEvent('landing_account_signin', 'auth:otp')
      void navigate(safeNextPath(next))
    } catch (e) {
      setError(authErrorMessage(e, 'Invalid code'))
    } finally {
      setBusy(false)
    }
  }

  if (ready && isSignedIn) return <Navigate to={safeNextPath(next)} replace />

  return (
    <V2PageShell showNav={false} showFooter={false} rail={false} contentId="login-content">
      {({ theme }) => (
        <>
          <Helmet>
            <title>Sign in — memrynote</title>
            <meta name="robots" content="noindex" />
          </Helmet>

          <div className="grid min-h-dvh w-full flex-1 gap-4 p-4 lg:grid-cols-2">
            <div className="flex flex-col px-3 pb-6 pt-4 sm:px-8 sm:pt-5">
              <Link
                to="/"
                className="group flex w-fit items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
              >
                <MemryMark width={24} height={20} />
                <span className="text-[18px] font-semibold leading-[1.2] tracking-[-0.02em] text-[var(--v2-ink)] transition-colors group-hover:text-[var(--v2-accent)]">
                  memrynote
                </span>
              </Link>

              <div className="flex flex-1 items-center justify-center py-10 sm:py-12">
                <div className="w-full max-w-[380px]">
                  <h1 className="text-center text-[30px] font-semibold leading-[1.16] tracking-[-0.035em] text-[var(--v2-ink)] text-balance sm:text-[36px]">
                    {toCheckout ? 'Sign in or create your account' : 'Sign in to memrynote'}
                  </h1>
                  <p className="mt-2.5 text-center text-[15px] leading-[1.5] text-[var(--v2-ink-soft)] text-balance sm:text-[16px]">
                    {toCheckout && step === 'email' ? (
                      'Sync is tied to your account. New here? Enter your email and we create one. Use the same email in the desktop app.'
                    ) : step === 'email' ? (
                      'Welcome back. Pick up where you left off.'
                    ) : (
                      <>
                        {/* data-ph-mask: keeps the entered email out of session replay */}
                        We emailed a 6-digit code to <span data-ph-mask>{email}</span>.
                      </>
                    )}
                  </p>

                  {checkoutSummary ? <CheckoutPlanSummary summary={checkoutSummary} /> : null}

                  <AnimatePresence>
                    {error ? (
                      <motion.p
                        key="login-error"
                        role="alert"
                        className="mt-4 flex items-center justify-center gap-1.5 text-center text-[14px] leading-[1.4] text-[var(--v2-word-red)]"
                        initial={reduce ? { opacity: 0 } : { opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4 }}
                        transition={{ duration: 0.18, ease: EASE }}
                      >
                        <ErrorAlertIcon />
                        <span>{error}</span>
                      </motion.p>
                    ) : null}
                  </AnimatePresence>

                  <button
                    type="button"
                    onClick={() => continueWithGoogle(next)}
                    className="mt-7 flex h-12 w-full cursor-pointer items-center justify-center gap-2.5 rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] text-[15px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2"
                  >
                    <GoogleIcon />
                    <span>Continue with Google</span>
                  </button>

                  <div className="flex items-center gap-3 py-5">
                    <span className="h-px flex-1 bg-[var(--v2-rule)]" />
                    <span className="text-[13px] leading-4 text-[var(--v2-ink-faint)]">or</span>
                    <span className="h-px flex-1 bg-[var(--v2-rule)]" />
                  </div>

                  {/* Step swap slides forward: outgoing form exits left, incoming enters from
                      the right. mode="wait" keeps them from overlapping; initial={false} skips
                      the entrance on first mount. */}
                  <AnimatePresence mode="wait" initial={false}>
                    {step === 'email' ? (
                      <motion.form
                        key="email"
                        className="space-y-2.5"
                        initial={reduce ? { opacity: 0 } : { opacity: 0, x: 8 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={reduce ? { opacity: 0 } : { opacity: 0, x: -8 }}
                        transition={{ duration: 0.2, ease: EASE }}
                        onSubmit={(e) => {
                          e.preventDefault()
                          void requestCode()
                        }}
                      >
                        <input
                          type="email"
                          autoComplete="email"
                          placeholder="Enter your email address"
                          aria-label="Email address"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="h-12 w-full rounded-[12px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-4 text-[15px] text-[var(--v2-ink)] placeholder:text-[var(--v2-ink-faint)] focus-visible:border-[var(--v2-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-accent)]/25"
                        />
                        <button
                          type="submit"
                          disabled={busy || !email}
                          className="flex h-12 w-full cursor-pointer items-center justify-center rounded-[12px] bg-[var(--v2-ink)] text-[15px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-40"
                        >
                          {busy ? 'Sending…' : 'Continue with email'}
                        </button>
                      </motion.form>
                    ) : (
                      <motion.form
                        key="code"
                        className="space-y-2.5"
                        initial={reduce ? { opacity: 0 } : { opacity: 0, x: 8 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={reduce ? { opacity: 0 } : { opacity: 0, x: -8 }}
                        transition={{ duration: 0.2, ease: EASE }}
                        onSubmit={(e) => {
                          e.preventDefault()
                          void verifyCode()
                        }}
                      >
                        <input
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          placeholder="123456"
                          aria-label="6-digit code"
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
                          className="v2-font-mono h-12 w-full rounded-[12px] border-[1.5px] border-[var(--v2-accent)] bg-[var(--v2-sheet)] px-4 text-center text-[16px] tracking-[0.4em] text-[var(--v2-ink)] placeholder:text-[var(--v2-ink-faint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-accent)]/25"
                        />
                        <button
                          type="submit"
                          disabled={busy || code.length !== 6}
                          className="flex h-12 w-full cursor-pointer items-center justify-center rounded-[12px] bg-[var(--v2-ink)] text-[15px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-40"
                        >
                          {busy ? 'Verifying…' : 'Verify & sign in'}
                        </button>
                        <button
                          type="button"
                          className="mx-auto block cursor-pointer pt-1.5 text-[13px] text-[var(--v2-ink-soft)] underline decoration-[var(--v2-rule-strong)] underline-offset-2 transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
                          onClick={() => {
                            setStep('email')
                            setCode('')
                            setError(null)
                          }}
                        >
                          Use a different email
                        </button>
                      </motion.form>
                    )}
                  </AnimatePresence>
                </div>
              </div>

              <p className="text-center text-[13px] leading-[1.45] text-[var(--v2-ink-soft)] text-balance">
                By continuing, you agree to our{' '}
                <Link
                  to="/terms"
                  className="text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-2 transition-colors hover:text-[var(--v2-accent)]"
                >
                  Terms
                </Link>{' '}
                and{' '}
                <Link
                  to="/privacy"
                  className="text-[var(--v2-ink)] underline decoration-[var(--v2-rule-strong)] underline-offset-2 transition-colors hover:text-[var(--v2-accent)]"
                >
                  Privacy Policy
                </Link>
                .
              </p>
            </div>

            <LoginShowcase theme={theme} />
          </div>
        </>
      )}
    </V2PageShell>
  )
}
