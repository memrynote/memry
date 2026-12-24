import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { Helmet } from 'react-helmet-async'
import { ArrowRight, Loader2 } from 'lucide-react'
import { trackLandingEvent } from '@/lib/analytics'
import { V2EyebrowBadge, V2PageHero } from '@/v2/components/V2InnerPrimitives'
import { V2PageShell } from '@/v2/components/V2PageShell'
import {
  IosBetaBentoSections,
  IosBetaPhonesShowcase
} from '@/v2/pages/ios-beta/IosBetaBentoSections'
import { DONE_MESSAGE } from '@/v2/pages/ios-beta/ios-beta-data'

type Status = 'idle' | 'loading' | 'success' | 'resent' | 'joined' | 'error'

const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const TURNSTILE_SITE_KEY: unknown = import.meta.env.VITE_TURNSTILE_SITE_KEY

/** The slice of the Turnstile browser API this page uses. */
interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string
      appearance: 'interaction-only'
      callback: (token: string) => void
      'expired-callback': () => void
      'error-callback': () => void
    }
  ): string
  remove(widgetId: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let turnstileScript: Promise<TurnstileApi> | undefined

function loadTurnstile(): Promise<TurnstileApi> {
  turnstileScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_URL
    script.async = true
    script.addEventListener('load', () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load'))
    )
    script.addEventListener('error', () => reject(new Error('Turnstile script failed to load')))
    document.head.append(script)
  })
  return turnstileScript
}

/**
 * Cloudflare Turnstile bot check. It stays invisible unless Cloudflare wants an interaction.
 * A token is single-use, so the form remounts this (new `key`) after each failed submit.
 */
function TurnstileWidget({ onToken }: { onToken: (token: string) => void }) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const sitekey = typeof TURNSTILE_SITE_KEY === 'string' ? TURNSTILE_SITE_KEY : ''
    let widgetId: string | undefined
    let cancelled = false
    const turnstileReady = sitekey
      ? loadTurnstile()
      : Promise.reject(new Error('VITE_TURNSTILE_SITE_KEY is not configured'))
    turnstileReady
      .then((turnstile) => {
        if (cancelled || !containerRef.current) return
        widgetId = turnstile.render(containerRef.current, {
          sitekey,
          appearance: 'interaction-only',
          callback: onToken,
          'expired-callback': () => onToken(''),
          'error-callback': () => onToken('')
        })
      })
      .catch((error: unknown) => console.error('[ios-beta]', error))
    return () => {
      cancelled = true
      if (widgetId) window.turnstile?.remove(widgetId)
    }
  }, [onToken])

  return <div ref={containerRef} className="mt-3 flex justify-center" />
}

function PhoneBadgeIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M12 18h.01" />
    </svg>
  )
}

/**
 * Invite form for the iPhone TestFlight beta. Unlisted (noindex, not in PAGE_META or the
 * sitemap): visitors arrive from /download, the phone hero, and the beta email. Through
 * /api/subscribe the address joins the external TestFlight group, so Apple sends the invite,
 * and the Resend "iOS beta" segment.
 */
export function IosBetaPage() {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const [errorMessage, setErrorMessage] = useState('')
  const [turnstileToken, setTurnstileToken] = useState('')
  const [attempt, setAttempt] = useState(0)

  const fail = (message: string) => {
    trackLandingEvent('landing_ios_beta_error', 'ios-beta')
    setErrorMessage(message)
    setStatus('error')
    setTurnstileToken('')
    setAttempt((count) => count + 1)
  }

  const handleSubmit = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (!email || status === 'loading') return
    if (!turnstileToken) {
      setErrorMessage('Please wait for the verification to finish, then try again.')
      setStatus('error')
      return
    }

    trackLandingEvent('landing_ios_beta_submit', 'ios-beta')
    setStatus('loading')
    setErrorMessage('')

    try {
      const response = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, list: 'ios-beta', turnstileToken })
      })
      const data = await response.json()

      if (response.ok && data.success) {
        trackLandingEvent('landing_ios_beta_success', 'ios-beta')
        setStatus(
          data.alreadyJoined === true
            ? 'joined'
            : data.alreadyInvited === true
              ? 'resent'
              : 'success'
        )
        setEmail('')
        return
      }

      fail(typeof data.error === 'string' ? data.error : 'Something went wrong')
    } catch {
      fail('Network error. Please try again.')
    }
  }

  const inviteForm =
    status === 'success' || status === 'resent' || status === 'joined' ? (
      <div className="mx-auto max-w-[440px] rounded-[16px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-5 py-4 shadow-[var(--v2-obj-shadow)]">
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- live status region; output element would change inline layout */}
        <p role="status" className="text-[15px] font-medium leading-6 text-[var(--v2-ink)]">
          {DONE_MESSAGE[status]}
        </p>
      </div>
    ) : (
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="relative w-[min(440px,calc(100vw-2.5rem))]"
      >
        <label className="sr-only" htmlFor="ios-beta-email">
          Email for your TestFlight invite
        </label>
        <input
          id="ios-beta-email"
          type="email"
          required
          autoComplete="email"
          placeholder="Email for your TestFlight invite"
          data-ph-mask
          value={email}
          disabled={status === 'loading'}
          onChange={(e) => {
            setEmail(e.target.value)
            if (status === 'error') setStatus('idle')
          }}
          className={`h-14 w-full rounded-[18px] border bg-[var(--v2-sheet)] ps-5 pe-[62px] text-start text-[15px] text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)] placeholder:text-[var(--v2-ink-faint)] focus:outline-none focus:ring-2 focus:ring-[var(--v2-accent)]/50 ${
            status === 'error' ? 'border-[var(--v2-word-red)]' : 'border-[var(--v2-rule-strong)]'
          }`}
        />
        <button
          type="submit"
          disabled={status === 'loading'}
          aria-label="Request an invite"
          className="absolute end-2.5 top-[28px] grid size-[38px] -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-[var(--v2-accent)] text-white transition-opacity duration-200 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 disabled:opacity-70"
        >
          {status === 'loading' ? (
            <Loader2 className="size-[18px] animate-spin" aria-hidden />
          ) : (
            <ArrowRight className="size-[18px] rtl:rotate-180" strokeWidth={2.2} aria-hidden />
          )}
        </button>

        <TurnstileWidget key={attempt} onToken={setTurnstileToken} />

        {status === 'error' && (
          <p role="alert" className="mt-3 text-center text-[14px] text-[var(--v2-word-red)]">
            {errorMessage}
          </p>
        )}
      </form>
    )

  return (
    <>
      <Helmet>
        <title>iPhone beta — memrynote</title>
        <meta
          name="description"
          content="Get an invite to the memrynote iPhone beta on TestFlight."
        />
        <meta name="robots" content="noindex" />
      </Helmet>

      <V2PageShell contentId="v2-ios-beta-content">
        {({ theme }) => (
          <>
            <V2PageHero
              badge={
                <V2EyebrowBadge tone="warm" icon={<PhoneBadgeIcon />}>
                  iPhone beta on TestFlight
                </V2EyebrowBadge>
              }
              line1="memrynote for iPhone."
              line2="Try the beta."
              subtitle="The iPhone beta is open on TestFlight. Leave the email you want the invite sent to, and Apple emails the TestFlight invite to that address."
              actions={<div className="flex w-full justify-center">{inviteForm}</div>}
              microcopy="Needs iOS 26 or later and the TestFlight app."
            >
              <IosBetaPhonesShowcase theme={theme} />
            </V2PageHero>

            <IosBetaBentoSections />
          </>
        )}
      </V2PageShell>
    </>
  )
}
