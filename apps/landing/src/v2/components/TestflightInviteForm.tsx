import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { ArrowRight, Loader2 } from 'lucide-react'
import { trackLandingEvent } from '@/lib/analytics'

type InviteFormState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'done'; readonly outcome: 'success' | 'resent' | 'joined' }
  | { readonly kind: 'error'; readonly message: string }

export type TestflightDoneMessages = Record<'success' | 'resent' | 'joined', string>

const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const TURNSTILE_SITE_KEY: unknown = import.meta.env.VITE_TURNSTILE_SITE_KEY

/** The slice of the Turnstile browser API this form uses. */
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Cloudflare Turnstile bot check. It stays invisible unless Cloudflare wants an interaction.
 * A token is single-use, so the form remounts this (new `key`) after each failed submit.
 */
function TurnstileWidget({
  logTag,
  onToken
}: {
  logTag: string
  onToken: (token: string) => void
}) {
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
      .catch((error: unknown) => console.error(`[${logTag}]`, error))
    return () => {
      cancelled = true
      if (widgetId) window.turnstile?.remove(widgetId)
    }
  }, [logTag, onToken])

  return <div ref={containerRef} className="mt-3 flex justify-center" />
}

export function TestflightInviteForm({
  inputId,
  analyticsTarget,
  doneMessages,
  placeholder = 'Email for your TestFlight invite'
}: {
  inputId: string
  analyticsTarget: string
  doneMessages: TestflightDoneMessages
  placeholder?: string
}) {
  const [email, setEmail] = useState('')
  const [state, setState] = useState<InviteFormState>({ kind: 'idle' })
  const [turnstileToken, setTurnstileToken] = useState('')
  const [attempt, setAttempt] = useState(0)

  const fail = (message: string) => {
    trackLandingEvent('landing_ios_beta_error', analyticsTarget)
    setState({ kind: 'error', message })
    setTurnstileToken('')
    setAttempt((count) => count + 1)
  }

  const handleSubmit = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (!email || state.kind === 'loading') return
    if (!turnstileToken) {
      setState({
        kind: 'error',
        message: 'Please wait for the verification to finish, then try again.'
      })
      return
    }

    trackLandingEvent('landing_ios_beta_submit', analyticsTarget)
    setState({ kind: 'loading' })

    try {
      const response = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, list: 'ios-beta', turnstileToken })
      })
      const raw: unknown = await response.json()
      const data = isRecord(raw) ? raw : {}

      if (response.ok && Boolean(data.success)) {
        trackLandingEvent('landing_ios_beta_success', analyticsTarget)
        const outcome =
          data.alreadyJoined === true
            ? 'joined'
            : data.alreadyInvited === true
              ? 'resent'
              : 'success'
        setState({ kind: 'done', outcome })
        setEmail('')
        return
      }

      fail(typeof data.error === 'string' ? data.error : 'Something went wrong')
    } catch {
      fail('Network error. Please try again.')
    }
  }

  if (state.kind === 'done') {
    return (
      <div className="mx-auto max-w-[440px] rounded-[16px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-5 py-4 shadow-[var(--v2-obj-shadow)]">
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- live status region; output element would change inline layout */}
        <p role="status" className="text-[15px] font-medium leading-6 text-[var(--v2-ink)]">
          {doneMessages[state.outcome]}
        </p>
      </div>
    )
  }

  const isLoading = state.kind === 'loading'
  const isError = state.kind === 'error'

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="relative w-[min(440px,calc(100vw-2.5rem))]"
    >
      <label className="sr-only" htmlFor={inputId}>
        {placeholder}
      </label>
      <input
        id={inputId}
        type="email"
        required
        autoComplete="email"
        placeholder={placeholder}
        data-ph-mask
        value={email}
        disabled={isLoading}
        onChange={(e) => {
          setEmail(e.target.value)
          if (isError) setState({ kind: 'idle' })
        }}
        className={`h-14 w-full rounded-[18px] border bg-[var(--v2-sheet)] ps-5 pe-[62px] text-start text-[15px] text-[var(--v2-ink)] shadow-[var(--v2-obj-shadow)] placeholder:text-[var(--v2-ink-faint)] focus:outline-none focus:ring-2 focus:ring-[var(--v2-accent)]/50 ${
          isError ? 'border-[var(--v2-word-red)]' : 'border-[var(--v2-rule-strong)]'
        }`}
      />
      <button
        type="submit"
        disabled={isLoading}
        aria-label="Request an invite"
        className="absolute end-2.5 top-[28px] grid size-[38px] -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-[var(--v2-accent)] text-white transition-opacity duration-200 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 disabled:opacity-70"
      >
        {isLoading ? (
          <Loader2 className="size-[18px] animate-spin" aria-hidden />
        ) : (
          <ArrowRight className="size-[18px] rtl:rotate-180" strokeWidth={2.2} aria-hidden />
        )}
      </button>

      <TurnstileWidget key={attempt} logTag={analyticsTarget} onToken={setTurnstileToken} />

      {state.kind === 'error' && (
        <p role="alert" className="mt-3 text-center text-[14px] text-[var(--v2-word-red)]">
          {state.message}
        </p>
      )}
    </form>
  )
}
