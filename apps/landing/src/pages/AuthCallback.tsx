import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Helmet } from 'react-helmet-async'
import { useAuth } from '@/contexts/use-auth'
import { registerWebDevice } from '@/lib/account/auth-client'
import { authErrorMessage } from '@/lib/account/auth-error'
import { SYNC_SERVER_URL } from '@/lib/account/config'
import { OAUTH_NEXT_STORAGE_KEY, safeNextPath } from '@/lib/account/next-path'
import { trackLandingEvent } from '@/lib/analytics'
import { V2PageShell } from '@/v2/components/V2PageShell'
import { MemryMark } from '@/v2/components/V2Primitives'

export function AuthCallbackPage() {
  const { api, storage, refreshSignedIn } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [callbackError, setCallbackError] = useState<string | null>(null)
  const ran = useRef(false)

  const code = params.get('code')
  const state = params.get('state')
  const missingParams = !code || !state

  useEffect(() => {
    if (ran.current) return
    ran.current = true
    // Reported from the effect, not the render: the prerendered shell has no query string,
    // so a render-time branch on it would never match the server HTML (React error #418).
    if (missingParams) {
      // oxlint-disable-next-line react/set-state-in-effect -- the query string is only trustworthy after hydration; see above
      setCallbackError('Missing OAuth parameters')
      return
    }
    void (async () => {
      try {
        const res = await api.publicJson<{ setupToken: string }>('/auth/oauth/google/callback', {
          method: 'POST',
          body: JSON.stringify({ code, state })
        })
        await registerWebDevice({ setupToken: res.setupToken, baseUrl: SYNC_SERVER_URL, storage })
        refreshSignedIn()
        trackLandingEvent('landing_account_signin', 'auth:google')
        const stored = sessionStorage.getItem(OAUTH_NEXT_STORAGE_KEY)
        sessionStorage.removeItem(OAUTH_NEXT_STORAGE_KEY)
        void navigate(safeNextPath(stored), { replace: true })
      } catch (e) {
        setCallbackError(authErrorMessage(e, 'Sign-in failed'))
      }
    })()
  }, [missingParams, code, state, api, storage, navigate, refreshSignedIn])

  const message = callbackError ?? 'Finishing sign-in…'

  return (
    <V2PageShell showNav={false} showFooter={false} rail={false} contentId="auth-callback-content">
      <Helmet>
        <title>Signing in — memrynote</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div className="flex min-h-dvh flex-1 flex-col items-center justify-center px-5 py-16">
        <div className="flex w-full max-w-[380px] flex-col items-center rounded-[24px] border border-[var(--v2-rule)] bg-[var(--v2-tile)] px-7 py-9 text-center">
          <div className="flex items-center gap-2">
            <MemryMark width={24} height={20} />
            <span className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--v2-ink)]">
              memrynote
            </span>
          </div>

          <p
            role={callbackError ? 'alert' : 'status'}
            className={`mt-5 text-[15px] leading-[1.5] ${
              callbackError ? 'text-[var(--v2-word-red)]' : 'text-[var(--v2-ink-soft)]'
            }`}
          >
            {message}
          </p>

          {callbackError ? (
            <Link to="/login" className="v2-btn v2-btn-primary mt-6 w-full">
              Back to sign in
            </Link>
          ) : null}
        </div>
      </div>
    </V2PageShell>
  )
}
