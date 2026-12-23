import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '@/contexts/use-auth'

const SUPPORT_EMAIL = 'support@memrynote.com'
const APP_STORE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions'
const GOOGLE_PLAY_SUBSCRIPTIONS_URL = 'https://play.google.com/store/account/subscriptions'

interface BillingStatus {
  email: string | null
  plan: string
  status: string
}

const INPUT_CLASS =
  'h-11 w-full rounded-[11px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-3.5 text-[14.5px] text-[var(--v2-ink)] placeholder:text-[var(--v2-ink-faint)] focus-visible:border-[var(--v2-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-accent)]/25'

const OUTLINE_BTN_CLASS =
  'inline-flex h-11 shrink-0 cursor-pointer items-center justify-center rounded-[11px] border border-[var(--v2-rule-strong)] bg-[var(--v2-sheet)] px-4 text-[14.5px] font-medium text-[var(--v2-ink)] transition-colors hover:bg-[var(--v2-surface-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-40'

const PRIMARY_BTN_CLASS =
  'inline-flex h-11 shrink-0 cursor-pointer items-center justify-center rounded-[11px] bg-[var(--v2-ink)] px-4 text-[14.5px] font-medium text-[var(--v2-paper)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-green)] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-40'

export function ProfileSection() {
  const { api, signOutLocal } = useAuth()
  const navigate = useNavigate()
  const [email, setEmail] = useState<string>('')
  const [newEmail, setNewEmail] = useState('')
  const [emailCode, setEmailCode] = useState('')
  const [emailStep, setEmailStep] = useState<'idle' | 'code'>('idle')
  const [deleteCode, setDeleteCode] = useState('')
  const [confirmText, setConfirmText] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => {
    api
      .authedJson<BillingStatus>('/auth/billing')
      .then((b) => setEmail(b.email ?? ''))
      .catch(() => {})
  }, [api])

  async function requestEmailChange() {
    setMsg(null)
    try {
      await api.authedJson('/auth/email/change', {
        method: 'POST',
        body: JSON.stringify({ newEmail })
      })
      setEmailStep('code')
      setMsg('Code sent to ' + newEmail)
    } catch {
      setMsg('Failed to send code. Try again.')
    }
  }

  async function verifyEmailChange() {
    setMsg(null)
    try {
      await api.authedJson('/auth/email/change/verify', {
        method: 'POST',
        body: JSON.stringify({ newEmail, code: emailCode })
      })
      setEmail(newEmail)
      setEmailStep('idle')
      setNewEmail('')
      setEmailCode('')
      setMsg('Email updated')
    } catch {
      setMsg('Invalid or expired code.')
    }
  }

  async function logoutEverywhere() {
    try {
      await api.authedFetch('/auth/logout-all', { method: 'POST' })
    } catch {
      // best-effort
    }
    signOutLocal()
    void navigate('/')
  }

  async function requestDeleteCode() {
    setMsg(null)
    if (!email) {
      // email only populates once /auth/billing loads; without it the OTP would
      // be requested for an empty address and never arrive.
      setMsg('Could not load your account email yet. Reload and try again.')
      return
    }
    try {
      await api.authedJson('/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ email })
      })
      setMsg('Confirmation code sent to ' + email)
    } catch {
      setMsg('Failed to send code. Try again.')
    }
  }

  async function deleteAccount() {
    setMsg(null)
    try {
      await api.authedJson('/auth/account', {
        method: 'DELETE',
        body: JSON.stringify({ code: deleteCode })
      })
      signOutLocal()
      void navigate('/')
    } catch {
      setMsg('Deletion failed. Try again.')
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="pb-2">
        <h1 className="text-[34px] font-semibold leading-[1.1] tracking-[-0.04em] text-[var(--v2-ink)] sm:text-[40px]">
          Profile
        </h1>
      </div>

      {/* Status messages ('Code sent to <email>', 'Confirmation code sent to
          <email>') can contain the account email — keep out of session replay. */}
      {msg ? (
        <output
          data-ph-mask
          className="block rounded-[14px] border border-[var(--v2-rule)] bg-[var(--v2-sheet)] px-4 py-3 text-[14px] leading-[1.45] text-[var(--v2-ink)]"
        >
          {msg}
        </output>
      ) : null}

      <section className="rounded-[22px] bg-[var(--v2-tile)] px-5 py-5.5 sm:px-7 sm:py-6.5">
        <h2 className="text-[15px] font-semibold leading-[1.25] text-[var(--v2-ink)]">Email</h2>
        <p className="mt-1.5 text-[15px] leading-[1.45] text-[var(--v2-ink-soft)]" data-ph-mask>
          {email || '—'}
        </p>

        {emailStep === 'idle' ? (
          <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
            <input
              type="email"
              placeholder="new@example.com"
              aria-label="New email address"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              className={INPUT_CLASS}
            />
            <button
              type="button"
              disabled={!newEmail}
              onClick={() => void requestEmailChange()}
              className={OUTLINE_BTN_CLASS}
            >
              Change
            </button>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
            <input
              inputMode="numeric"
              maxLength={6}
              placeholder="123456"
              aria-label="6-digit verification code"
              value={emailCode}
              onChange={(e) => setEmailCode(e.target.value)}
              className={`${INPUT_CLASS} v2-font-mono tracking-[0.25em]`}
            />
            <button
              type="button"
              disabled={emailCode.length !== 6}
              onClick={() => void verifyEmailChange()}
              className={PRIMARY_BTN_CLASS}
            >
              Confirm
            </button>
          </div>
        )}
      </section>

      <section className="rounded-[22px] bg-[var(--v2-tile)] px-5 py-5.5 sm:px-7 sm:py-6.5">
        <h2 className="text-[15px] font-semibold leading-[1.25] text-[var(--v2-ink)]">
          Support &amp; sessions
        </h2>
        <div className="mt-4 flex flex-wrap gap-2.5">
          <a href={`mailto:${SUPPORT_EMAIL}`} className={OUTLINE_BTN_CLASS}>
            Contact support
          </a>
          <button
            type="button"
            onClick={() => void logoutEverywhere()}
            className={OUTLINE_BTN_CLASS}
          >
            Log out everywhere
          </button>
        </div>
      </section>

      <section className="rounded-[22px] border border-[var(--v2-word-red)]/30 bg-[var(--v2-tile)] px-5 py-5.5 sm:px-7 sm:py-6.5">
        <h2 className="text-[15px] font-semibold leading-[1.25] text-[var(--v2-word-red)]">
          Delete account
        </h2>
        <p className="mt-1.5 text-[14.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
          This permanently erases your account and synced data. It cannot be undone.
        </p>
        {/* DELETE /auth/account cancels no store subscription, and Google Play's account
            deletion policy requires saying so (#4607). */}
        <p className="mt-2 text-[14.5px] leading-[1.55] text-[var(--v2-ink-soft)]">
          If you subscribe through the App Store or Google Play, cancel the subscription in{' '}
          <a
            className="font-medium text-[var(--v2-badge-warm-accent)] underline underline-offset-2"
            href={APP_STORE_SUBSCRIPTIONS_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            App Store subscriptions
          </a>{' '}
          or{' '}
          <a
            className="font-medium text-[var(--v2-badge-warm-accent)] underline underline-offset-2"
            href={GOOGLE_PLAY_SUBSCRIPTIONS_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Google Play subscriptions
          </a>{' '}
          first. Deleting your account does not stop the store from billing you.
        </p>
        <div className="mt-4 flex flex-col gap-2.5">
          <div>
            <button
              type="button"
              disabled={!email}
              onClick={() => void requestDeleteCode()}
              className={OUTLINE_BTN_CLASS}
            >
              Email me a confirmation code
            </button>
          </div>
          <input
            inputMode="numeric"
            maxLength={6}
            placeholder="Confirmation code"
            aria-label="Account deletion confirmation code"
            value={deleteCode}
            onChange={(e) => setDeleteCode(e.target.value)}
            className={INPUT_CLASS}
          />
          <input
            placeholder='Type "DELETE" to confirm'
            aria-label='Type "DELETE" to confirm account deletion'
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            className={INPUT_CLASS}
          />
          <div className="pt-1">
            <button
              type="button"
              disabled={confirmText !== 'DELETE' || deleteCode.length !== 6}
              onClick={() => void deleteAccount()}
              className="inline-flex h-11 cursor-pointer items-center justify-center rounded-[11px] bg-[var(--v2-word-red)] px-4.5 text-[14.5px] font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--v2-word-red)] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-40"
            >
              Delete my account
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
