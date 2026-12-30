import { useEffect, useId, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
import { Loader2, Rss, X } from 'lucide-react'
import { trackLandingEvent } from '@/lib/analytics'
import { CHANGELOG_RSS_PATH } from '@/lib/changelog'
import { BASE_URL } from '@/lib/seo'

interface GetUpdatesModalProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly returnFocusRef?: RefObject<HTMLButtonElement | null>
}

type SubscribeFormState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'submitting' }
  | { readonly kind: 'subscribed' }
  | { readonly kind: 'error'; readonly message: string }

function parseSubscribeResponse(data: unknown): { success: boolean; error: string | null } {
  if (!data || typeof data !== 'object') {
    return { success: false, error: null }
  }

  const success = 'success' in data && data.success === true
  const error = 'error' in data && typeof data.error === 'string' ? data.error : null

  return { success, error }
}

function GetUpdatesDialog({ onClose, returnFocusRef }: Omit<GetUpdatesModalProps, 'open'>) {
  const titleId = useId()
  const emailInputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const copyTimerRef = useRef<number | null>(null)
  const [email, setEmail] = useState('')
  const [formState, setFormState] = useState<SubscribeFormState>({ kind: 'idle' })
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const trigger = returnFocusRef?.current ?? null
    inputRef.current?.focus({ preventScroll: true })

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      trigger?.focus({ preventScroll: true })
    }
  }, [onClose, returnFocusRef])

  const handleSubmit = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (!email || formState.kind === 'submitting') return

    trackLandingEvent('landing_newsletter_submit', 'newsletter:changelog')
    setFormState({ kind: 'submitting' })

    try {
      const response = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      })
      const parsed = parseSubscribeResponse(await response.json())

      if (response.ok && parsed.success) {
        trackLandingEvent('landing_newsletter_success', 'newsletter:changelog')
        setFormState({ kind: 'subscribed' })
        setEmail('')
        return
      }

      trackLandingEvent('landing_newsletter_error', 'newsletter:changelog')
      setFormState({
        kind: 'error',
        message: parsed.error ?? 'Something went wrong. Please try again.'
      })
    } catch {
      trackLandingEvent('landing_newsletter_error', 'newsletter:changelog')
      setFormState({ kind: 'error', message: 'Network error. Please try again.' })
    }
  }

  const handleCopyRss = async () => {
    const rssUrl = `${BASE_URL}${CHANGELOG_RSS_PATH}`
    try {
      await navigator.clipboard.writeText(rssUrl)
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, 2000)
    } catch {
      setCopied(false)
    }
  }

  const isSubmitting = formState.kind === 'submitting'

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close updates dialog"
        onClick={onClose}
        className="fixed inset-0 cursor-default bg-black/35 backdrop-blur-[2px]"
      />

      <dialog
        open
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-10 m-0 flex w-full max-w-[420px] flex-col gap-4.5 rounded-[16px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-6 pt-6 pb-5.5 text-start text-[var(--v2-ink)] shadow-[0_24px_56px_-18px_rgb(0_0_0/0.24)]"
      >
        <div className="flex items-center justify-between gap-4">
          <h2
            id={titleId}
            className="text-[17px] font-semibold leading-5.5 tracking-[-0.02em] text-[var(--v2-ink)]"
          >
            Get updates
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-[var(--v2-ink-faint)] transition-colors hover:bg-[var(--v2-tile)] hover:text-[var(--v2-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <X className="size-3.75" strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>

        <p className="text-[13.5px] leading-5 text-[var(--v2-ink-soft)]">
          Release notes in your inbox when a new version ships.
        </p>

        {formState.kind === 'subscribed' ? (
          <p className="text-[13.5px] font-medium leading-5 text-[var(--v2-ink)]">
            You&rsquo;re subscribed. New releases will land in your inbox.
          </p>
        ) : (
          <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-2.5">
            <label htmlFor={emailInputId} className="sr-only">
              Email address
            </label>
            <div className="flex h-10.5 w-full items-center justify-between gap-2 rounded-[10px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] ps-3 pe-1.25 transition-[border-color,box-shadow] focus-within:border-[var(--v2-ink-soft)] focus-within:ring-2 focus-within:ring-[var(--v2-ink)]/12">
              <input
                ref={inputRef}
                id={emailInputId}
                type="email"
                required
                autoComplete="email"
                placeholder="you@domain.com"
                value={email}
                disabled={isSubmitting}
                onChange={(event) => {
                  setEmail(event.target.value)
                  if (formState.kind === 'error') {
                    setFormState({ kind: 'idle' })
                  }
                }}
                className="min-w-0 flex-1 bg-transparent text-[13.5px] leading-4.5 text-[var(--v2-ink)] placeholder:text-[var(--v2-ink-faint)] focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-[7px] bg-[var(--v2-ink)] px-3 text-[12.5px] font-medium leading-4 text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] disabled:opacity-60"
              >
                {isSubmitting ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  'Subscribe'
                )}
              </button>
            </div>

            {formState.kind === 'error' && (
              <p role="alert" className="text-[12.5px] leading-4.5 text-[var(--v2-word-red)]">
                {formState.message}
              </p>
            )}
          </form>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-[var(--v2-rule)] pt-3.5">
          <a
            href={CHANGELOG_RSS_PATH}
            className="inline-flex items-center gap-1.5 text-[var(--v2-ink-soft)] transition-colors hover:text-[var(--v2-ink)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            <Rss className="size-3 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span className="v2-font-mono text-[11.5px] leading-4">{CHANGELOG_RSS_PATH}</span>
          </a>

          <button
            type="button"
            onClick={() => void handleCopyRss()}
            className="cursor-pointer text-[12px] font-medium leading-4 text-[var(--v2-ink)] transition-opacity hover:opacity-75 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)]"
          >
            {copied ? 'Copied' : 'Copy RSS'}
          </button>
        </div>
      </dialog>
    </div>
  )
}

export function GetUpdatesModal({ open, onClose, returnFocusRef }: GetUpdatesModalProps) {
  if (!open) return null
  return <GetUpdatesDialog onClose={onClose} returnFocusRef={returnFocusRef} />
}
