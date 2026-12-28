import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const serviceMocks = vi.hoisted(() => ({
  authService: {
    requestOtp: vi.fn(),
    verifyOtp: vi.fn(),
    resendOtp: vi.fn(),
    initOAuth: vi.fn(),
    retryOAuth: vi.fn(),
    cancelOAuth: vi.fn(),
    refreshToken: vi.fn(),
    setupFirstDevice: vi.fn(),
    setupNewAccount: vi.fn(),
    beginEncryptionSetup: vi.fn(),
    completeEncryptionSetup: vi.fn(),
    cancelEncryptionSetup: vi.fn(),
    linkViaRecovery: vi.fn(),
    getAccountInfo: vi.fn(),
    logout: vi.fn()
  },
  setupService: {
    confirmRecoveryPhrase: vi.fn()
  },
  deviceService: {
    getDevices: vi.fn()
  }
}))

const toastWarning = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { warning: toastWarning } }))

vi.mock('@/services/auth-service', () => ({
  SETUP_CONFLICT: 'account-setup-conflict',
  authService: serviceMocks.authService
}))

vi.mock('@/services/device-service', () => ({
  setupService: serviceMocks.setupService,
  deviceService: serviceMocks.deviceService
}))

vi.mock('@/services/sync-account-service', () => ({
  onSessionExpired: vi.fn((cb: EventCallback<{ reason: string }>) => {
    sessionExpiredCallback = cb
    return vi.fn()
  })
}))

vi.mock('@/services/sync-service', () => ({
  onSyncStatusChanged: vi.fn((cb: EventCallback<{ status: string; lastSyncAt?: number }>) => {
    syncStatusCallback = cb
    return () => {
      if (syncStatusCallback === cb) syncStatusCallback = null
    }
  })
}))

vi.mock('../../../generated/bindings', () => ({
  events: {
    authSessionRefreshedEvent: {
      listen: vi.fn(async (handler: (event: { payload: object }) => void) => {
        const cb = (): void => handler({ payload: {} })
        tokenRefreshedCallback = cb
        return () => {
          if (tokenRefreshedCallback === cb) tokenRefreshedCallback = null
        }
      })
    },
    syncLinkingFinalizedEvent: {
      listen: vi.fn(
        async (handler: (event: { payload: { deviceId?: string; error?: string } }) => void) => {
          const cb: EventCallback<{ deviceId?: string; error?: string }> = (payload) =>
            handler({ payload })
          linkingFinalizedCallback = cb
          return () => {
            if (linkingFinalizedCallback === cb) linkingFinalizedCallback = null
          }
        }
      )
    },
    authOauthCallbackEvent: {
      listen: vi.fn(
        async (handler: (event: { payload: { code: string; state: string } }) => void) => {
          const cb = (payload: { code: string; state: string }): void => handler({ payload })
          oauthCallback = cb
          return () => {
            if (oauthCallback === cb) oauthCallback = null
          }
        }
      )
    },
    authOauthErrorEvent: {
      listen: vi.fn(async (handler: (event: { payload: { error: string } }) => void) => {
        const cb = (payload: { error?: string }): void =>
          handler({ payload: { error: payload.error ?? '' } })
        oauthErrorCallback = cb
        return () => {
          if (oauthErrorCallback === cb) oauthErrorCallback = null
        }
      })
    },
    billingStatusChangedEvent: {
      listen: vi.fn(async (handler: (event: { payload: Record<string, unknown> }) => void) => {
        const cb = (payload: Record<string, unknown> = {}): void => handler({ payload })
        billingStatusCallback = cb
        return () => {
          if (billingStatusCallback === cb) billingStatusCallback = null
        }
      })
    }
  }
}))

import { AuthProvider, useAuth } from './auth-context'
import { BodyNotPulledNotice } from '@/components/note/locked-note-notice'

type EventCallback<T = any> = (event: T) => void

let sessionExpiredCallback: EventCallback<{ reason: string }> | null = null
let tokenRefreshedCallback: (() => void) | null = null
let syncStatusCallback: EventCallback<{ status: string; lastSyncAt?: number }> | null = null
let oauthErrorCallback: EventCallback<{ error?: string }> | null = null
let linkingFinalizedCallback: EventCallback<{ deviceId?: string; error?: string }> | null = null
let oauthCallback: EventCallback<{ code: string; state: string }> | null = null
let billingStatusCallback: EventCallback<Record<string, unknown>> | null = null

const signedOut = {
  signedIn: false,
  email: null,
  deviceId: null,
  needsRecoveryConfirmation: false,
  encryptionState: 'not-required',
  plan: null
}

const signedIn = {
  signedIn: true,
  email: 'kaan@example.com',
  deviceId: 'current-device',
  needsRecoveryConfirmation: false,
  encryptionState: 'ready',
  plan: 'pro'
}

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>
}

describe('AuthProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionExpiredCallback = null
    tokenRefreshedCallback = null
    syncStatusCallback = null
    oauthErrorCallback = null
    linkingFinalizedCallback = null
    oauthCallback = null
    billingStatusCallback = null
    serviceMocks.authService.getAccountInfo.mockResolvedValue(signedOut)
    serviceMocks.authService.cancelOAuth.mockResolvedValue({ success: true })
    serviceMocks.authService.cancelEncryptionSetup.mockResolvedValue({ success: true })
    serviceMocks.authService.linkViaRecovery.mockResolvedValue({
      success: true,
      deviceId: 'linked-device'
    })
    serviceMocks.authService.refreshToken.mockResolvedValue({ success: true })
    serviceMocks.authService.requestOtp.mockResolvedValue({ success: true, expiresIn: 90 })
    serviceMocks.authService.resendOtp.mockResolvedValue({ success: true, expiresIn: 60 })
    serviceMocks.authService.verifyOtp.mockResolvedValue({
      success: true,
      needsSetup: false,
      needsRecoveryInput: false,
      deviceId: 'new-device',
      isPaid: false,
      encryptionState: 'not-required'
    })
    serviceMocks.authService.setupNewAccount.mockResolvedValue({
      success: true,
      deviceId: 'new-device'
    })
    serviceMocks.authService.initOAuth.mockResolvedValue({
      state: 'oauth-state',
      authorizationUrl: 'https://accounts.google.com/auth?state=oauth-state',
      browserOpened: true
    })
    serviceMocks.authService.setupFirstDevice.mockResolvedValue({
      success: true,
      deviceId: 'oauth-device',
      needsRecoverySetup: false,
      needsRecoveryInput: false,
      isPaid: false,
      encryptionState: 'not-required'
    })
    serviceMocks.setupService.confirmRecoveryPhrase.mockResolvedValue({ success: true })
    serviceMocks.authService.logout.mockResolvedValue({ success: true })
  })

  it('signs free OTP accounts straight in without legacy setupNewAccount or recovery screens', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))
    expect(result.current.state.wizardStep).toBe('sign-in')

    let requestResult: { expiresIn?: number } | undefined
    await act(async () => {
      requestResult = await result.current.requestOtp('kaan@example.com')
    })
    expect(requestResult).toEqual({ expiresIn: 90 })
    expect(result.current.state.email).toBe('kaan@example.com')

    let resendResult: { expiresIn?: number } | null | undefined
    await act(async () => {
      resendResult = await result.current.resendOtp()
    })
    expect(resendResult).toEqual({ expiresIn: 60 })

    let otpResult: unknown
    await act(async () => {
      otpResult = await result.current.verifyOtp('123456')
    })
    expect(otpResult).toEqual({
      deviceId: 'new-device',
      needsRecoverySetup: false,
      needsRecoveryInput: false,
      encryptionState: 'not-required'
    })
    expect(serviceMocks.authService.setupNewAccount).not.toHaveBeenCalled()
    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.needsRecoverySetup).toBe(false)
    expect(result.current.state.encryptionState).toBe('not-required')
    expect(result.current.state.encryptionPromptOpen).toBe(false)

    await act(async () => {
      await result.current.confirmRecoveryPhrase()
    })
    expect(result.current.state.status).toBe('authenticated')

    let linked: unknown
    await act(async () => {
      linked = await result.current.linkViaRecovery('recovery phrase')
    })
    expect(linked).toEqual({ deviceId: 'linked-device' })
    expect(result.current.state.deviceId).toBe('linked-device')
    expect(result.current.state.encryptionState).toBe('ready')

    await act(async () => {
      await result.current.logout()
    })
    expect(result.current.state.status).toBe('unauthenticated')
  })

  it('signs paid unconfigured OTP accounts in, populates billingPlan, and opens the deferred encryption prompt', async () => {
    serviceMocks.authService.verifyOtp.mockResolvedValueOnce({
      success: true,
      needsSetup: true,
      needsRecoveryInput: false,
      deviceId: 'paid-device',
      isPaid: true,
      encryptionState: 'setup-needed'
    })
    serviceMocks.authService.getAccountInfo.mockResolvedValueOnce(signedOut).mockResolvedValueOnce({
      signedIn: true,
      email: 'kaan@example.com',
      deviceId: 'paid-device',
      needsRecoveryConfirmation: false,
      encryptionState: 'setup-needed',
      plan: 'pro'
    })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))
    await act(async () => {
      await result.current.requestOtp('kaan@example.com')
    })

    let otpResult: unknown
    await act(async () => {
      otpResult = await result.current.verifyOtp('123456')
    })

    expect(serviceMocks.authService.setupNewAccount).not.toHaveBeenCalled()
    expect(otpResult).toEqual({
      deviceId: 'paid-device',
      needsRecoverySetup: false,
      needsRecoveryInput: false,
      encryptionState: 'setup-needed'
    })
    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.encryptionState).toBe('setup-needed')
    expect(result.current.state.billingPlan).toBe('pro')
    expect(result.current.state.encryptionPromptOpen).toBe(true)
  })

  it('keeps an already-authenticated session intact when QR unlock finalization reports an error', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValueOnce({
      signedIn: true,
      email: 'kaan@example.com',
      deviceId: 'unlock-device',
      needsRecoveryConfirmation: false,
      encryptionState: 'unlock-needed',
      plan: 'pro'
    })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
    expect(result.current.state.encryptionPromptOpen).toBe(true)

    act(() => {
      linkingFinalizedCallback?.({ error: 'keychain write failed' })
    })

    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.encryptionPromptOpen).toBe(true)
    expect(result.current.state.error).toBe('keychain write failed')
  })

  it('opens the encryption prompt on cold launch and on live free-to-paid billing upgrades', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValueOnce({
      signedIn: true,
      email: 'kaan@example.com',
      deviceId: 'free-device',
      needsRecoveryConfirmation: false,
      encryptionState: 'not-required',
      plan: 'free'
    })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
    expect(result.current.state.encryptionState).toBe('not-required')
    expect(result.current.state.encryptionPromptOpen).toBe(false)

    // Upgrade on web -> BillingStatusChangedEvent fires -> account info reports setup-needed
    serviceMocks.authService.getAccountInfo.mockResolvedValue({
      signedIn: true,
      email: 'kaan@example.com',
      deviceId: 'free-device',
      needsRecoveryConfirmation: false,
      encryptionState: 'setup-needed',
      plan: 'pro'
    })
    await act(async () => {
      billingStatusCallback?.({ plan: 'pro', status: 'active' })
      await Promise.resolve()
    })

    await waitFor(() => expect(result.current.state.encryptionState).toBe('setup-needed'))
    expect(result.current.state.billingPlan).toBe('pro')
    expect(result.current.state.encryptionPromptOpen).toBe(true)

    // Dismissing for this session cancels in-memory setup and suppresses re-open on focus refresh
    act(() => {
      result.current.dismissEncryptionPrompt()
    })
    expect(serviceMocks.authService.cancelEncryptionSetup).toHaveBeenCalledTimes(1)
    expect(result.current.state.encryptionPromptOpen).toBe(false)
    expect(result.current.state.encryptionPromptDismissedForSession).toBe(true)

    await act(async () => {
      billingStatusCallback?.({ plan: 'pro', status: 'active' })
      await Promise.resolve()
    })
    expect(result.current.state.encryptionPromptOpen).toBe(false)

    // Explicit reopen works, and 409 conflict flips into unlock-needed
    act(() => {
      result.current.openEncryptionPrompt()
    })
    expect(result.current.state.encryptionPromptOpen).toBe(true)

    act(() => {
      result.current.markEncryptionUnlockNeeded()
    })
    expect(result.current.state.encryptionState).toBe('unlock-needed')
    expect(result.current.state.encryptionPromptOpen).toBe(true)

    act(() => {
      result.current.markEncryptionReady('ready-device')
    })
    expect(result.current.state.encryptionState).toBe('ready')
    expect(result.current.state.deviceId).toBe('ready-device')
    expect(result.current.state.encryptionPromptOpen).toBe(false)
  })

  it('opens the encryption prompt automatically on cold launch when setup or unlock is needed', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValueOnce({
      signedIn: true,
      email: 'kaan@example.com',
      deviceId: 'paid-device',
      needsRecoveryConfirmation: false,
      encryptionState: 'setup-needed',
      plan: 'plus'
    })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
    expect(result.current.state.encryptionState).toBe('setup-needed')
    expect(result.current.state.billingPlan).toBe('plus')
    expect(result.current.state.encryptionPromptOpen).toBe(true)
  })

  it('signs out and shows the keychain entries a sign-out could not remove', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
    serviceMocks.authService.logout.mockResolvedValue({
      success: true,
      keychainWarning: 'Failed to remove: master-key, refresh-token'
    })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('authenticated'))

    await act(async () => {
      await result.current.logout()
    })

    expect(result.current.state.status).toBe('unauthenticated')
    expect(toastWarning).toHaveBeenCalledWith('Failed to remove: master-key, refresh-token')
  })

  it('fills in the address main fetches for a session restored without one', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValue({ ...signedIn, email: null })
    serviceMocks.deviceService.getDevices.mockResolvedValue({
      devices: [],
      email: 'kaan@example.com',
      needsRecoveryConfirmation: false
    })

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(result.current.state.email).toBe('kaan@example.com'))
    expect(result.current.state.status).toBe('authenticated')
  })

  it('stays signed in with no address while main cannot fetch it', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValue({ ...signedIn, email: null })
    serviceMocks.deviceService.getDevices.mockResolvedValue({
      devices: [],
      email: undefined,
      needsRecoveryConfirmation: false
    })

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(serviceMocks.deviceService.getDevices).toHaveBeenCalledTimes(1))
    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.email).toBeNull()
  })

  it('checks existing auth and responds to session, OAuth, and linking events', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
    expect(result.current.state.deviceId).toBe('current-device')
    expect(result.current.state.email).toBe('kaan@example.com')

    act(() => {
      sessionExpiredCallback?.({ reason: 'refresh_rejected' })
    })
    expect(result.current.state.status).toBe('unauthenticated')

    await act(async () => {
      await result.current.initOAuth()
    })
    act(() => {
      oauthErrorCallback?.({ error: 'OAuth failed' })
    })
    expect(result.current.state.status).toBe('error')
    expect(result.current.state.error).toBe('OAuth failed')
    expect(result.current.state.wizardError).toBe('OAuth failed')

    act(() => {
      result.current.clearError()
      result.current.clearWizardError()
    })
    expect(result.current.state.error).toBeNull()
    expect(result.current.state.wizardError).toBeNull()

    act(() => {
      linkingFinalizedCallback?.({ deviceId: 'linked-final' })
    })
    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.deviceId).toBe('linked-final')
  })

  describe('session survives network failures', () => {
    it('stays signed in when an advisory session-expired arrives', async () => {
      serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
      const { result } = renderHook(() => useAuth(), { wrapper })
      await waitFor(() => expect(result.current.state.status).toBe('authenticated'))

      act(() => {
        sessionExpiredCallback?.({ reason: 'token_expired' })
      })

      expect(result.current.state.status).toBe('authenticated')
    })

    // An editor waiting for its server body is told to sign in once the session ends, and only
    // then: no pull runs as this user until they sign in again (#5342).
    it('turns a waiting editor signed out once the session ends after the open', async () => {
      serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
      render(<BodyNotPulledNotice />, { wrapper })
      await waitFor(() => expect(serviceMocks.authService.refreshToken).toHaveBeenCalled())
      const notice = screen.getByTestId('note-body-not-pulled')
      expect(notice).toHaveTextContent(/^Waiting for sync/)

      act(() => {
        sessionExpiredCallback?.({ reason: 'token_expired' })
      })
      expect(notice).toHaveTextContent(/^Waiting for sync/)

      act(() => {
        sessionExpiredCallback?.({ reason: 'refresh_rejected' })
      })
      expect(notice).toHaveTextContent(
        'Signed out — read-only until you sign in and this note syncs'
      )
    })

    it('signs out when the keychain no longer holds a refresh token', async () => {
      serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
      const { result } = renderHook(() => useAuth(), { wrapper })
      await waitFor(() => expect(result.current.state.status).toBe('authenticated'))

      act(() => {
        sessionExpiredCallback?.({ reason: 'credentials_missing' })
      })

      expect(result.current.state.status).toBe('unauthenticated')
    })

    it('stays signed in when the first refresh fails on the network', async () => {
      serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
      serviceMocks.authService.refreshToken.mockResolvedValue({
        success: false,
        sessionEnded: false,
        error: 'Token refresh failed'
      })

      const { result } = renderHook(() => useAuth(), { wrapper })

      await waitFor(() => expect(serviceMocks.authService.refreshToken).toHaveBeenCalled())
      await act(async () => {
        await Promise.resolve()
      })
      expect(result.current.state.status).toBe('authenticated')
    })

    it('signs out when the first refresh reports the session ended', async () => {
      serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
      serviceMocks.authService.refreshToken.mockResolvedValue({
        success: false,
        sessionEnded: true,
        error: 'Token refresh failed'
      })

      const { result } = renderHook(() => useAuth(), { wrapper })

      await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))
    })

    it('leaves the signed-out state when main refreshes a token', async () => {
      serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
      const { result } = renderHook(() => useAuth(), { wrapper })
      await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
      act(() => {
        sessionExpiredCallback?.({ reason: 'refresh_rejected' })
      })
      expect(result.current.state.status).toBe('unauthenticated')

      act(() => {
        tokenRefreshedCallback?.()
      })

      await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
      expect(result.current.state.deviceId).toBe('current-device')
      expect(result.current.state.email).toBe('kaan@example.com')
    })

    it('stays signed out on a sync after the server ended the session', async () => {
      serviceMocks.authService.getAccountInfo.mockResolvedValue(signedIn)
      const { result } = renderHook(() => useAuth(), { wrapper })
      await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
      act(() => {
        sessionExpiredCallback?.({ reason: 'refresh_rejected' })
      })

      act(() => {
        syncStatusCallback?.({ status: 'idle', lastSyncAt: Date.now() })
      })
      await act(async () => {
        await Promise.resolve()
      })

      expect(serviceMocks.authService.getAccountInfo).toHaveBeenCalledTimes(1)
      expect(result.current.state.status).toBe('unauthenticated')
    })

    it('leaves the signed-out state when a sync succeeds', async () => {
      serviceMocks.authService.getAccountInfo
        .mockRejectedValueOnce(new Error('device lookup failed'))
        .mockResolvedValue(signedIn)
      const { result } = renderHook(() => useAuth(), { wrapper })
      await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))

      act(() => {
        syncStatusCallback?.({ status: 'idle', lastSyncAt: Date.now() - 60_000 })
      })
      expect(serviceMocks.authService.getAccountInfo).toHaveBeenCalledTimes(1)
      expect(result.current.state.status).toBe('unauthenticated')

      act(() => {
        syncStatusCallback?.({ status: 'idle', lastSyncAt: Date.now() })
      })

      await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
    })
  })

  it('keeps a known device signed back in by email when its old launch refresh returns late', async () => {
    const refresh = Promise.withResolvers<{ success: boolean; sessionEnded: boolean }>()
    serviceMocks.authService.getAccountInfo.mockResolvedValueOnce(signedIn)
    serviceMocks.authService.refreshToken.mockReturnValueOnce(refresh.promise)
    serviceMocks.authService.verifyOtp.mockResolvedValue({
      success: true,
      needsSetup: false,
      needsRecoveryInput: false,
      deviceId: 'current-device'
    })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(serviceMocks.authService.refreshToken).toHaveBeenCalled())
    act(() => sessionExpiredCallback?.({ reason: 'refresh_rejected' }))
    expect(result.current.state.status).toBe('unauthenticated')
    await act(async () => {
      await result.current.requestOtp('kaan@example.com')
    })

    let otpResult: unknown
    await act(async () => {
      otpResult = await result.current.verifyOtp('123456')
    })

    expect(otpResult).toEqual({
      deviceId: 'current-device',
      needsRecoverySetup: false,
      needsRecoveryInput: false,
      encryptionState: 'ready'
    })
    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.deviceId).toBe('current-device')
    expect(result.current.state.wizardStep).toBe('idle')

    await act(async () => {
      refresh.resolve({ success: false, sessionEnded: true })
    })
    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.deviceId).toBe('current-device')
  })

  it('keeps existing devices in recovery setup when recovery confirmation is pending', async () => {
    serviceMocks.authService.getAccountInfo.mockResolvedValue({
      ...signedIn,
      needsRecoveryConfirmation: true
    })

    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(result.current.state.status).toBe('authenticating'))
    expect(result.current.state.deviceId).toBe('current-device')
    expect(result.current.state.email).toBe('kaan@example.com')
    expect(result.current.state.needsRecoverySetup).toBe(true)
    expect(result.current.state.wizardStep).toBe('recovery-display')
    expect(serviceMocks.authService.refreshToken).not.toHaveBeenCalled()
  })

  it('supports OAuth callback state checks and wizard state helpers', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))

    await act(async () => {
      expect(await result.current.initOAuth()).toEqual({
        state: 'oauth-state',
        authorizationUrl: 'https://accounts.google.com/auth?state=oauth-state',
        browserOpened: true
      })
    })

    act(() => {
      result.current.setWizardStep('linking-scan', {
        linkingSessionId: 'session-1',
        verificationCode: '246810',
        expiresAt: 123
      })
    })
    expect(result.current.oauthSession?.state).toBe('oauth-state')

    await act(async () => {
      oauthCallback?.({ code: 'ignored-code', state: 'wrong-state' })
      await Promise.resolve()
    })
    expect(serviceMocks.authService.setupFirstDevice).not.toHaveBeenCalled()

    await act(async () => {
      oauthCallback?.({ code: 'oauth-code', state: 'oauth-state' })
      await Promise.resolve()
    })

    await waitFor(() => expect(result.current.state.deviceId).toBe('oauth-device'))
    expect(result.current.state.status).toBe('authenticated')
    expect(result.current.state.encryptionState).toBe('not-required')
    expect(result.current.state.encryptionPromptOpen).toBe(false)
    expect(result.current.state.wizardStep).toBe('idle')

    act(() => {
      result.current.setWizardError('Wizard failed')
      result.current.resetWizard()
      result.current.resetAuthState()
    })

    expect(result.current.state.wizardStep).toBe('sign-in')
    expect(result.current.state.status).toBe('unauthenticated')
  })

  it('routes Google OAuth paid-unconfigured sign-in into the deferred encryption prompt with billingPlan', async () => {
    serviceMocks.authService.setupFirstDevice.mockResolvedValueOnce({
      success: true,
      deviceId: 'oauth-paid-device',
      needsRecoverySetup: true,
      needsRecoveryInput: false,
      isPaid: true,
      encryptionState: 'setup-needed'
    })
    serviceMocks.authService.getAccountInfo.mockResolvedValueOnce(signedOut).mockResolvedValueOnce({
      signedIn: true,
      email: 'kaan@example.com',
      deviceId: 'oauth-paid-device',
      needsRecoveryConfirmation: false,
      encryptionState: 'setup-needed',
      plan: 'plus'
    })
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))

    await act(async () => {
      await result.current.initOAuth()
    })
    await act(async () => {
      oauthCallback?.({ code: 'oauth-code', state: 'oauth-state' })
      await Promise.resolve()
    })

    await waitFor(() => expect(result.current.state.status).toBe('authenticated'))
    expect(result.current.state.deviceId).toBe('oauth-paid-device')
    expect(result.current.state.encryptionState).toBe('setup-needed')
    expect(result.current.state.billingPlan).toBe('plus')
    expect(result.current.state.encryptionPromptOpen).toBe(true)
    expect(result.current.state.wizardStep).toBe('idle')
  })

  it('surfaces a failed OAuth init instead of spinning forever', async () => {
    // Regression: the main handler resolves with a { success: false, error }
    // envelope (withErrorHandler) when OAuth init fails. initOAuth must treat
    // that as an error and return null so the wizard stops the spinner and
    // shows the message, rather than advancing with an undefined state.
    serviceMocks.authService.initOAuth.mockResolvedValueOnce({
      success: false,
      error: 'Failed to get OAuth URL from server'
    })

    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))

    await act(async () => {
      expect(await result.current.initOAuth()).toBeNull()
    })
    expect(result.current.state.status).toBe('error')
    expect(result.current.state.error).toBe('Failed to get OAuth URL from server')
  })

  it('surfaces service errors through state and thrown messages', async () => {
    serviceMocks.authService.requestOtp.mockResolvedValueOnce({
      success: false,
      error: 'mail down'
    })

    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))

    let requestError: unknown
    await act(async () => {
      try {
        await result.current.requestOtp('kaan@example.com')
      } catch (err) {
        requestError = err
      }
    })
    expect(requestError).toEqual(new Error('mail down'))
    await waitFor(() => expect(result.current.state.error).toBe('mail down'))

    serviceMocks.authService.setupFirstDevice.mockResolvedValueOnce({ error: 'setup failed' })
    await act(async () => {
      expect(
        await result.current.setupFirstDevice({
          provider: 'google',
          oauthToken: 'token',
          state: 'state'
        })
      ).toEqual({ error: 'setup failed' })
    })
    expect(result.current.state.error).toBe('setup failed')
  })

  it('covers unauthenticated error branches and rejected device flows', async () => {
    serviceMocks.authService.getAccountInfo.mockRejectedValueOnce(new Error('device lookup failed'))
    const { result } = renderHook(() => useAuth(), { wrapper })

    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))

    await expect(async () => result.current.verifyOtp('000000')).rejects.toThrow('No email set')
    await expect(async () => result.current.resendOtp()).rejects.toThrow('No email set')

    serviceMocks.authService.initOAuth.mockRejectedValueOnce(new Error('oauth start failed'))
    await act(async () => {
      expect(await result.current.initOAuth()).toBeNull()
    })
    expect(result.current.state.status).toBe('error')

    await act(async () => {
      await result.current.requestOtp('kaan@example.com')
    })

    serviceMocks.authService.verifyOtp.mockResolvedValueOnce({
      success: false,
      error: 'bad code'
    })
    await expect(async () => result.current.verifyOtp('bad')).rejects.toThrow('bad code')

    serviceMocks.authService.verifyOtp.mockResolvedValueOnce({
      success: true,
      needsSetup: false,
      needsRecoveryInput: true,
      encryptionState: 'unlock-needed'
    })
    await act(async () => {
      expect(await result.current.verifyOtp('123456')).toEqual({
        deviceId: '',
        needsRecoverySetup: true,
        needsRecoveryInput: true,
        encryptionState: 'unlock-needed'
      })
    })

    serviceMocks.authService.resendOtp.mockResolvedValueOnce({
      success: false,
      error: 'resend failed'
    })
    await expect(async () => result.current.resendOtp()).rejects.toThrow('resend failed')

    serviceMocks.authService.setupFirstDevice.mockRejectedValueOnce(
      new Error('device setup failed')
    )
    await act(async () => {
      expect(
        await result.current.setupFirstDevice({
          provider: 'google',
          oauthToken: 'token',
          state: 'state'
        })
      ).toBeNull()
    })

    serviceMocks.setupService.confirmRecoveryPhrase.mockResolvedValueOnce({ success: false })
    await expect(async () => result.current.confirmRecoveryPhrase()).rejects.toThrow(
      'Failed to confirm recovery phrase'
    )
    serviceMocks.authService.linkViaRecovery.mockResolvedValueOnce({
      success: false,
      error: 'link failed'
    })
    await expect(async () => result.current.linkViaRecovery('bad phrase')).rejects.toThrow(
      'link failed'
    )

    act(() => {
      linkingFinalizedCallback?.({ error: 'linking finalized failed' })
    })
    expect(result.current.state.error).toBe('linking finalized failed')
  })

  it('surfaces OAuth callback setup errors and guards provider usage', async () => {
    expect(() => renderHook(() => useAuth())).toThrow('useAuth must be used within an AuthProvider')

    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current.state.status).toBe('unauthenticated'))

    await act(async () => {
      await result.current.initOAuth()
    })

    serviceMocks.authService.setupFirstDevice.mockResolvedValueOnce({
      error: 'google setup failed'
    })
    await act(async () => {
      oauthCallback?.({ code: 'oauth-code', state: 'oauth-state' })
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.wizardError).toBe('google setup failed'))

    await act(async () => {
      await result.current.initOAuth()
    })

    serviceMocks.authService.setupFirstDevice.mockRejectedValueOnce(new Error('google threw'))
    await act(async () => {
      oauthCallback?.({ code: 'oauth-code', state: 'oauth-state' })
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.state.wizardError).toBe('google threw'))
  })
})
