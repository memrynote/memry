import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider, useAuth } from '@/contexts/auth-context'
import type * as Bindings from '../../../../generated/bindings'
import {
  commands,
  type AuthOAuthStarted,
  type AuthOtpVerified
} from '../../../../generated/bindings'
import { SetupWizard } from './setup-wizard'

const state = 'manual-browser-state'
const authorizationUrl = `https://accounts.google.com/o/oauth2/v2/auth?state=${state}`
type Commands = typeof Bindings.commands
const { initOAuth, retryOAuth, cancelOAuthCommand, setupFirstDevice, listeners } = vi.hoisted(
  () => ({
    initOAuth: vi.fn<Commands['authInitOauth']>(),
    cancelOAuthCommand: vi.fn<Commands['authCancelOauth']>(),
    retryOAuth: vi.fn<Commands['authRetryOauth']>(),
    setupFirstDevice: vi.fn<Commands['syncSetupFirstDevice']>(),
    listeners: new Map<string, (payload: unknown) => void>()
  })
)
let oauthCallback: ((payload: { code: string; state: string }) => void) | undefined
let oauthError: ((payload: { error: string }) => void) | undefined

// The sign-in reaches Rust through its generated commands and events.
vi.mock('../../../../generated/bindings', async () => {
  const actual = await import('@tests/utils/binding-mocks')
  const event = (name: string) => ({
    listen: async (handler: (received: { payload: unknown }) => void) => {
      const callback = (payload: unknown): void => handler({ payload })
      listeners.set(name, callback)
      return () => {
        if (listeners.get(name) === callback) listeners.delete(name)
      }
    }
  })
  return {
    ...actual,
    commands: {
      ...actual.commands,
      authRequestOtp: vi.fn<Commands['authRequestOtp']>().mockResolvedValue({ expiresIn: 60 }),
      authResendOtp: vi.fn<Commands['authResendOtp']>().mockResolvedValue({ expiresIn: 60 }),
      authVerifyOtp: vi.fn<Commands['authVerifyOtp']>(),
      authCancelOtp: vi.fn<Commands['authCancelOtp']>(),
      authInitOauth: initOAuth,
      authRetryOauth: retryOAuth,
      authCancelOauth: cancelOAuthCommand,
      syncSetupFirstDevice: setupFirstDevice,
      accountGetInfo: vi.fn().mockResolvedValue({
        signedIn: false,
        email: null,
        deviceId: null,
        needsRecoveryConfirmation: false,
        encryptionState: 'not-required',
        plan: null
      }),
      authRefreshToken: vi.fn().mockResolvedValue({ success: true, sessionEnded: false })
    },
    events: {
      ...actual.events,
      authOtpDetectedEvent: event('otp'),
      authSessionExpiredEvent: event('expired'),
      syncStatusChangedEvent: event('status'),
      authOauthCallbackEvent: event('callback'),
      authOauthErrorEvent: event('error'),
      authSessionRefreshedEvent: event('refreshed'),
      billingStatusChangedEvent: event('billing')
    }
  }
})

function AuthStatus() {
  const { state: auth, cancelOAuth } = useAuth()
  return (
    <>
      <output aria-label="Authentication status">{auth.status}</output>
      <button onClick={cancelOAuth}>Cancel Google sign-in</button>
    </>
  )
}

function renderSignIn() {
  return render(
    <AuthProvider>
      <SetupWizard />
      <AuthStatus />
    </AuthProvider>
  )
}

it.each(['success', 'failure'])(
  'ignores a late %s after leaving pending email verification and allows retry',
  async (outcome) => {
    const user = userEvent.setup()
    const pending = Promise.withResolvers<AuthOtpVerified>()
    const cancelled = Promise.withResolvers<null>()
    vi.mocked(commands.authCancelOtp).mockReturnValueOnce(cancelled.promise)
    const verified: AuthOtpVerified = {
      isNewUser: false,
      needsSetup: false,
      needsRecoveryInput: false,
      deviceId: 'known-device',
      isPaid: false,
      encryptionState: 'ready'
    }
    vi.mocked(commands.authVerifyOtp)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(verified)
    renderSignIn()
    const enterCode = async () => {
      await user.type(await screen.findByLabelText('Email address'), 'owner@example.invalid')
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      await user.type(await screen.findByLabelText('6-digit verification code'), '123456')
    }

    await enterCode()
    expect(screen.getByLabelText('6-digit verification code')).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Use a different email' }))
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument()
    await act(async () => cancelled.resolve(null))
    await waitFor(() => expect(screen.getByLabelText('Email address')).toBeEnabled())
    await act(async () => {
      if (outcome === 'success') pending.resolve(verified)
      else pending.reject(new Error('Expired code'))
    })

    expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^unauthenticated$/)
    expect(screen.getByLabelText('Email address')).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await enterCode()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    )
  }
)

it.each(['success', 'failure'])(
  'ignores a delayed resend %s after returning to email entry and leaves a fresh attempt intact',
  async (outcome) => {
    const user = userEvent.setup()
    const pendingResend = Promise.withResolvers<{ expiresIn: number }>()
    const verified: AuthOtpVerified = {
      isNewUser: false,
      needsSetup: false,
      needsRecoveryInput: false,
      deviceId: 'known-device',
      isPaid: false,
      encryptionState: 'ready'
    }
    vi.mocked(commands.authRequestOtp).mockResolvedValue({ expiresIn: 0 })
    vi.mocked(commands.authResendOtp)
      .mockReturnValueOnce(pendingResend.promise)
      .mockResolvedValue({ expiresIn: 45 })
    vi.mocked(commands.authCancelOtp).mockResolvedValue(null)
    vi.mocked(commands.authVerifyOtp).mockResolvedValue(verified)
    renderSignIn()

    await user.type(await screen.findByLabelText('Email address'), 'first@example.invalid')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByRole('button', { name: 'Resend code' }))
    await user.click(screen.getByRole('button', { name: 'Use a different email' }))
    await waitFor(() => expect(screen.getByLabelText('Email address')).toBeEnabled())

    await act(async () => {
      if (outcome === 'success') pendingResend.resolve({ expiresIn: 60 })
      else pendingResend.reject(new Error('Rate limited'))
    })

    // Must stay on email entry, never reopen OTP without an email or surface a stale error.
    expect(screen.getByLabelText('Email address')).toBeEnabled()
    expect(screen.queryByLabelText('6-digit verification code')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^unauthenticated$/)

    // A second delayed resend that settles after a new email attempt has already started
    // must also leave the new attempt untouched, and valid resend + single verify must succeed.
    const staleForNewAttempt = Promise.withResolvers<{ expiresIn: number }>()
    vi.mocked(commands.authResendOtp)
      .mockReturnValueOnce(staleForNewAttempt.promise)
      .mockResolvedValueOnce({ expiresIn: 45 })

    await user.type(screen.getByLabelText('Email address'), 'second@example.invalid')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByRole('button', { name: 'Resend code' }))
    await user.click(screen.getByRole('button', { name: 'Use a different email' }))
    await waitFor(() => expect(screen.getByLabelText('Email address')).toBeEnabled())

    await user.type(screen.getByLabelText('Email address'), 'third@example.invalid')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByLabelText('6-digit verification code')).toBeEnabled()

    await act(async () => {
      if (outcome === 'success') staleForNewAttempt.resolve({ expiresIn: 99 })
      else staleForNewAttempt.reject(new Error('Stale resend error'))
    })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText(/third@example\.invalid/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Resend code' }))
    await waitFor(() => expect(commands.authResendOtp).toHaveBeenCalledTimes(3))
    await user.type(screen.getByLabelText('6-digit verification code'), '654321')
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    )
    expect(commands.authVerifyOtp).toHaveBeenCalledExactlyOnceWith('654321')
  }
)

it.each(['success', 'failure'])(
  'ignores a late resend %s that settles after OTP verification already succeeded',
  async (outcome) => {
    const user = userEvent.setup()
    const pendingResend = Promise.withResolvers<{ expiresIn: number }>()
    vi.mocked(commands.authRequestOtp).mockResolvedValueOnce({ expiresIn: 0 })
    vi.mocked(commands.authResendOtp).mockReturnValueOnce(pendingResend.promise)
    vi.mocked(commands.authVerifyOtp).mockResolvedValueOnce({
      isNewUser: false,
      needsSetup: false,
      needsRecoveryInput: false,
      deviceId: 'known-device',
      isPaid: false,
      encryptionState: 'ready'
    })
    renderSignIn()

    await user.type(await screen.findByLabelText('Email address'), 'owner@example.invalid')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(await screen.findByRole('button', { name: 'Resend code' }))
    await user.type(screen.getByLabelText('6-digit verification code'), '123456')
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    )

    await act(async () => {
      if (outcome === 'success') pendingResend.resolve({ expiresIn: 60 })
      else pendingResend.reject(new Error('Late resend error'))
    })

    expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    expect(screen.queryByLabelText('6-digit verification code')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  }
)

it('keeps resend state consistent when cancelling OTP fails while a resend is in flight', async () => {
  const user = userEvent.setup()
  const pendingResend = Promise.withResolvers<{ expiresIn: number }>()
  vi.mocked(commands.authRequestOtp).mockResolvedValueOnce({ expiresIn: 0 })
  vi.mocked(commands.authResendOtp)
    .mockReturnValueOnce(pendingResend.promise)
    .mockResolvedValueOnce({ expiresIn: 45 })
  vi.mocked(commands.authCancelOtp).mockRejectedValueOnce(new Error('Cancel failed'))
  renderSignIn()

  await user.type(await screen.findByLabelText('Email address'), 'owner@example.invalid')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.click(await screen.findByRole('button', { name: 'Resend code' }))
  await user.click(screen.getByRole('button', { name: 'Use a different email' }))

  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Cancel failed'))
  await act(async () => {
    pendingResend.resolve({ expiresIn: 30 })
  })

  expect(screen.getByLabelText('6-digit verification code')).toBeEnabled()
  expect(screen.getByText(/Resend in/)).toBeInTheDocument()
})

describe('Google sign-in browser recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    listeners.clear()
    oauthCallback = (payload) => listeners.get('callback')?.(payload)
    oauthError = (payload) => listeners.get('error')?.(payload)
    initOAuth.mockResolvedValue({ state, authorizationUrl, browserOpened: false })
    retryOAuth.mockResolvedValue({ browserOpened: true })
    cancelOAuthCommand.mockResolvedValue(null)
    setupFirstDevice.mockResolvedValue({
      deviceId: 'known-device',
      needsRecoverySetup: false,
      needsRecoveryInput: false,
      isPaid: false,
      encryptionState: 'not-required'
    })
  })

  it('copies the fallback link and completes only the matching manual callback', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    renderSignIn()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    )

    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    const copyButton = await screen.findByRole('button', { name: 'Copy sign-in link' })
    expect(copyButton).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Try opening browser again' })).toBeEnabled()
    await user.click(copyButton)
    expect(copy).toHaveBeenCalledWith(authorizationUrl)
    expect(screen.getByLabelText('Authentication status')).toHaveTextContent('authenticating')

    act(() => oauthCallback?.({ code: 'wrong-code', state: 'wrong-state' }))
    expect(setupFirstDevice).not.toHaveBeenCalled()

    act(() => oauthCallback?.({ code: 'manual-code', state }))
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    )
    expect(setupFirstDevice).toHaveBeenCalledExactlyOnceWith('google', 'manual-code', state)
    expect(screen.queryByRole('button', { name: 'Copy sign-in link' })).not.toBeInTheDocument()

    act(() => oauthCallback?.({ code: 'manual-code', state }))
    expect(setupFirstDevice).toHaveBeenCalledTimes(1)
  })

  it('keeps the same sign-in session available after another browser failure and a successful retry', async () => {
    const user = userEvent.setup()
    retryOAuth.mockResolvedValueOnce({ browserOpened: false })
    renderSignIn()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    )

    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    await user.click(await screen.findByRole('button', { name: 'Try opening browser again' }))
    await waitFor(() => expect(retryOAuth).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Copy sign-in link' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Try opening browser again' }))
    await waitFor(() => expect(retryOAuth).toHaveBeenCalledTimes(2))
    expect(retryOAuth.mock.calls).toEqual([[state], [state]])
    expect(initOAuth).toHaveBeenCalledTimes(1)

    act(() => oauthCallback?.({ code: 'retry-code', state }))
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    )
    expect(setupFirstDevice).toHaveBeenCalledWith('google', 'retry-code', state)
  })

  it.each(['command error', 'rejected IPC'])(
    'preserves the actionable initiation error after a %s',
    async (failure) => {
      const user = userEvent.setup()
      const message = 'Google sign-in is unavailable. Check your connection and try again.'
      const wrappedMessage = `Error invoking remote method 'sync:auth:init-oauth': Error: ${message}`
      if (failure === 'command error') {
        initOAuth.mockRejectedValueOnce({
          kind: 'api',
          code: 'oauth_init',
          message: wrappedMessage
        })
      } else {
        initOAuth.mockRejectedValueOnce(new Error(wrappedMessage))
      }
      renderSignIn()
      await waitFor(() =>
        expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
      )

      await user.click(screen.getByRole('button', { name: 'Continue with Google' }))

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled()
        expect(screen.getByRole('alert')).toHaveTextContent(message)
        expect(screen.getByRole('alert')).not.toHaveTextContent('Failed to start Google sign-in')
      })
      expect(screen.getByRole('textbox', { name: 'Email address' })).toBeEnabled()
    }
  )

  it('shows only the current method’s error when switching between email and Google', async () => {
    const user = userEvent.setup()
    vi.mocked(commands.authRequestOtp).mockRejectedValueOnce(new Error('Could not send code'))
    initOAuth.mockRejectedValueOnce(new Error('Google unavailable'))
    renderSignIn()
    const email = await screen.findByLabelText('Email address')
    const submit = screen.getByRole('button', { name: 'Continue' })
    const google = screen.getByRole('button', { name: 'Continue with Google' })

    await user.type(email, 'owner@example')
    await user.click(submit)
    expect(email).toHaveAccessibleDescription('Please enter a valid email address')
    await user.click(google)
    expect(email).not.toBeInvalid()
    expect(screen.getByRole('alert')).toHaveTextContent('Google unavailable')

    await user.type(email, '.invalid')
    await user.click(submit)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not send code')
    expect(email).toHaveAccessibleDescription('Could not send code')
    await user.click(google)
    await user.click(await screen.findByRole('button', { name: 'Use another sign-in method' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not show an error when a cancelled pending initiation settles', async () => {
    const user = userEvent.setup()
    let finishLaunch: ((result: AuthOAuthStarted) => void) | undefined
    initOAuth.mockImplementationOnce(
      () =>
        new Promise<AuthOAuthStarted>((resolve) => {
          finishLaunch = resolve
        })
    )
    renderSignIn()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    )

    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Cancel Google sign-in' }))
    // Rust ends the attempt once the start in flight has opened it.
    expect(cancelOAuthCommand).toHaveBeenCalledOnce()
    await act(async () => {
      finishLaunch?.({ state, authorizationUrl, browserOpened: false })
    })

    expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled()
    expect(screen.getByRole('textbox', { name: 'Email address' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Sign-in link' })).not.toBeInTheDocument()
  })

  it('accepts a matching callback that arrives before the browser launch IPC settles', async () => {
    const user = userEvent.setup()
    let finishLaunch: ((result: AuthOAuthStarted) => void) | undefined
    initOAuth.mockImplementationOnce(
      () =>
        new Promise<AuthOAuthStarted>((resolve) => {
          finishLaunch = resolve
        })
    )
    renderSignIn()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    )

    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    act(() => oauthCallback?.({ code: 'early-code', state }))
    await act(async () => {
      finishLaunch?.({ state, authorizationUrl, browserOpened: true })
    })

    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    )
    expect(setupFirstDevice).toHaveBeenCalledExactlyOnceWith('google', 'early-code', state)
  })

  it('allows another sign-in method after cancellation and ignores the abandoned callback', async () => {
    const user = userEvent.setup()
    renderSignIn()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    )
    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    await user.click(await screen.findByRole('button', { name: 'Use another sign-in method' }))

    // The loopback closes and the session signs out, not only the wizard.
    expect(cancelOAuthCommand).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled()
    expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    act(() => oauthCallback?.({ code: 'abandoned-code', state }))
    expect(setupFirstDevice).not.toHaveBeenCalled()

    initOAuth.mockResolvedValueOnce({
      state: 'new-state',
      authorizationUrl: 'https://accounts.google.com/auth?state=new-state',
      browserOpened: false
    })
    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    await screen.findByRole('button', { name: 'Copy sign-in link' })
    act(() => oauthCallback?.({ code: 'abandoned-code', state }))
    expect(setupFirstDevice).not.toHaveBeenCalled()
    act(() => oauthCallback?.({ code: 'new-code', state: 'new-state' }))
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent(/^authenticated$/)
    )
    expect(setupFirstDevice).toHaveBeenCalledExactlyOnceWith('google', 'new-code', 'new-state')
  })

  it('reenables sign-in when the main process expires the waiting session', async () => {
    const user = userEvent.setup()
    renderSignIn()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    )
    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    await screen.findByRole('button', { name: 'Copy sign-in link' })

    act(() => oauthError?.({ error: 'Sign-in expired. Please try again.' }))

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Copy sign-in link' })).not.toBeInTheDocument()
    expect(
      screen.getAllByRole('alert').some((alert) => alert.textContent?.includes('Sign-in expired'))
    ).toBe(true)
    act(() => oauthCallback?.({ code: 'expired-code', state }))
    expect(setupFirstDevice).not.toHaveBeenCalled()
  })

  it('shows a copy failure without discarding the sign-in link or session', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('Clipboard denied'))
    renderSignIn()
    await waitFor(() =>
      expect(screen.getByLabelText('Authentication status')).toHaveTextContent('unauthenticated')
    )

    await user.click(screen.getByRole('button', { name: 'Continue with Google' }))
    await user.click(await screen.findByRole('button', { name: 'Copy sign-in link' }))
    expect(await screen.findByText(/Could not copy the sign-in link/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Sign-in link' })).toHaveValue(authorizationUrl)
    expect(screen.getByRole('button', { name: 'Try opening browser again' })).toBeEnabled()
    expect(screen.getByLabelText('Authentication status')).toHaveTextContent('authenticating')
    expect(initOAuth).toHaveBeenCalledTimes(1)
  })
})
