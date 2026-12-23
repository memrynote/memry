import {
  createContext,
  useContext,
  useReducer,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode
} from 'react'
import { authService } from '@/services/auth-service'
import { onSessionExpired } from '@/services/sync-account-service'
import { onSyncStatusChanged } from '@/services/sync-service'
import { useOAuthSignIn } from '@/hooks/use-oauth-sign-in'
import type {
  EncryptionState,
  InitOAuthResult,
  SetupFirstDeviceResult
} from '@memry/contracts/ipc-auth'
import { extractErrorMessage, getIpcErrorCode, IpcFailureError } from '@/lib/ipc-error'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { deviceService, setupService } from '@/services/device-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { events } from '../../../generated/bindings'
import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import { isSessionEndedReason } from '@memry/contracts/ipc-events'
import {
  authReducer,
  initialState,
  type AuthState,
  type VerifyOtpResult,
  type WizardData,
  type WizardStep,
  type WizardVaultSummary
} from './auth-reducer'

export type {
  AuthState,
  SetupFirstDeviceResult,
  VerifyOtpResult,
  WizardData,
  WizardStep,
  WizardVaultSummary
}

interface AuthContextValue {
  state: AuthState
  requestOtp: (email: string) => Promise<{ expiresIn?: number }>
  verifyOtp: (code: string) => Promise<VerifyOtpResult>
  resendOtp: () => Promise<{ expiresIn?: number }>
  oauthSession: InitOAuthResult | null
  isOAuthBusy: boolean
  initOAuth: () => Promise<InitOAuthResult | null>
  retryOAuth: () => Promise<void>
  cancelOAuth: () => void
  setupFirstDevice: (input: {
    provider: 'google'
    oauthToken: string
    state: string
  }) => Promise<SetupFirstDeviceResult | null>
  confirmRecoveryPhrase: () => Promise<void>
  linkViaRecovery: (phrase: string) => Promise<{ deviceId?: string }>
  linkingCompleted: (deviceId?: string) => void
  openEncryptionPrompt: () => void
  dismissEncryptionPrompt: () => void
  markEncryptionReady: (deviceId?: string, options?: { keepPromptOpen?: boolean }) => void
  markEncryptionUnlockNeeded: () => void
  refreshAccountEncryptionState: () => Promise<EncryptionState | null>
  logout: () => Promise<void>
  clearError: () => void
  resetAuthState: () => void
  setWizardStep: (step: WizardStep, data?: WizardData) => void
  setWizardError: (error: string) => void
  clearWizardError: () => void
  resetWizard: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

/** `useAuth` for a component that may render outside an `AuthProvider`. */
export const useAuthOptional = (): AuthContextValue | null => useContext(AuthContext)

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}

interface AuthProviderProps {
  children: ReactNode
}

function needsEncryptionAction(state: EncryptionState): boolean {
  return state === 'setup-needed' || state === 'unlock-needed'
}

export const AuthProvider = ({ children }: AuthProviderProps): React.JSX.Element => {
  const [state, dispatch] = useReducer(authReducer, initialState)

  const applyFirstDeviceResult = useCallback(
    (result: SetupFirstDeviceResult, routeWizard: boolean) => {
      const encryptionState = result.encryptionState
      if (encryptionState === 'not-required') {
        dispatch({
          type: 'OTP_VERIFIED',
          deviceId: result.deviceId ?? '',
          needsRecoverySetup: false,
          encryptionState: 'not-required',
          openEncryptionPrompt: false
        })
        return
      }
      if (encryptionState === 'setup-needed') {
        dispatch({
          type: 'OTP_VERIFIED',
          deviceId: result.deviceId ?? '',
          needsRecoverySetup: false,
          encryptionState: 'setup-needed',
          openEncryptionPrompt: true
        })
        return
      }
      if (encryptionState === 'ready') {
        dispatch({
          type: 'OTP_VERIFIED',
          deviceId: result.deviceId ?? '',
          needsRecoverySetup: false,
          encryptionState: 'ready',
          openEncryptionPrompt: false
        })
        return
      }
      if (encryptionState === 'unlock-needed' || result.needsRecoveryInput) {
        dispatch({
          type: 'OTP_VERIFIED',
          deviceId: '',
          needsRecoverySetup: true,
          encryptionState: 'unlock-needed',
          openEncryptionPrompt: false
        })
        if (routeWizard) dispatch({ type: 'WIZARD_SET_STEP', step: 'linking-choice' })
        return
      }
      dispatch({
        type: 'OTP_VERIFIED',
        deviceId: result.deviceId ?? '',
        needsRecoverySetup: !!result.needsRecoverySetup,
        openEncryptionPrompt: false
      })
      if (routeWizard && result.needsRecoverySetup) {
        dispatch({ type: 'WIZARD_SET_STEP', step: 'recovery-display' })
      }
    },
    []
  )

  const onOAuthStart = useCallback(() => dispatch({ type: 'SET_AUTHENTICATING' }), [])
  const onOAuthError = useCallback((error: string) => {
    dispatch({ type: 'SET_ERROR', error })
    dispatch({ type: 'WIZARD_SET_ERROR', error })
  }, [])
  const onOAuthCancel = useCallback(() => {
    dispatch({ type: 'CHECK_UNAUTHENTICATED' })
    dispatch({ type: 'WIZARD_CLEAR_ERROR' })
  }, [])
  const onOAuthVerified = useCallback(
    (result: SetupFirstDeviceResult) => {
      applyFirstDeviceResult(result, true)
    },
    [applyFirstDeviceResult]
  )
  const { oauthSession, isOAuthBusy, initOAuth, retryOAuth, cancelOAuth } = useOAuthSignIn({
    onStart: onOAuthStart,
    onVerified: onOAuthVerified,
    onError: onOAuthError,
    onCancel: onOAuthCancel
  })
  // Set while the server has ended the session: refresh stays blocked, so a
  // sync that still lands proves nothing about a session the user can keep.
  const sessionEndedRef = useRef(false)

  useEffect(() => {
    const checkAuth = async (): Promise<void> => {
      dispatch({ type: 'CHECK_START' })
      try {
        // From this device alone (keychain and config), so offline or waiting on a refresh
        // still reads as signed in.
        const result = await authService.getAccountInfo()
        if (result.signedIn) {
          const deviceId = result.deviceId ?? ''
          const email = result.email ?? undefined
          const encryptionState = result.encryptionState ?? 'not-required'
          const billingPlan = result.plan ?? null
          if (result.needsRecoveryConfirmation) {
            dispatch({
              type: 'CHECK_RECOVERY_PENDING',
              deviceId,
              email,
              encryptionState,
              billingPlan
            })
            return
          }
          dispatch({
            type: 'CHECK_AUTHENTICATED',
            deviceId,
            email,
            encryptionState,
            billingPlan,
            openEncryptionPrompt: needsEncryptionAction(encryptionState)
          })
          // Offline at launch or right after a wake is not a sign-out: main
          // keeps the tokens and refreshes again once the server answers.
          const refreshResult = await authService.refreshToken()
          if (!refreshResult.success && refreshResult.sessionEnded) {
            sessionEndedRef.current = true
            dispatch({ type: 'RESET_AUTH' })
            return
          }
          // A keychain session whose config lost the address (a profile reset): main fetches
          // it with the device list and keeps it unknown while offline.
          if (!email) {
            const devices = await deviceService.getDevices().catch(() => null)
            if (devices?.email) dispatch({ type: 'EMAIL_RESTORED', email: devices.email })
          }
        } else {
          dispatch({ type: 'CHECK_UNAUTHENTICATED' })
        }
      } catch {
        dispatch({ type: 'CHECK_UNAUTHENTICATED' })
      }
    }
    void checkAuth()
  }, [])

  useEffect(() => {
    const unsubscribe = onSessionExpired(({ reason }) => {
      if (!isSessionEndedReason(reason)) return
      sessionEndedRef.current = true
      dispatch({ type: 'RESET_AUTH' })
    })
    return unsubscribe
  }, [])

  // A fresh token or a sync that finished after this window showed the user
  // as signed out proves main still holds a live session.
  useEffect(() => {
    if (state.status === 'authenticated') sessionEndedRef.current = false
    if (state.status !== 'unauthenticated') return undefined
    let cancelled = false
    const signedOutAt = Date.now()
    const recheck = (): void => {
      authService
        .getAccountInfo()
        .then((result) => {
          if (cancelled || result.needsRecoveryConfirmation || !result.signedIn) return
          const encryptionState = result.encryptionState ?? 'not-required'
          dispatch({
            type: 'CHECK_AUTHENTICATED',
            deviceId: result.deviceId ?? '',
            email: result.email ?? undefined,
            encryptionState,
            billingPlan: result.plan ?? null,
            openEncryptionPrompt: needsEncryptionAction(encryptionState)
          })
        })
        .catch(() => {})
    }
    const unsubscribeToken = subscribeToEvent(events.authSessionRefreshedEvent, recheck)
    const unsubscribeStatus = onSyncStatusChanged(({ status, lastSyncAt }) => {
      if (sessionEndedRef.current) return
      if (status === 'idle' && lastSyncAt !== undefined && lastSyncAt >= signedOutAt) recheck()
    })
    return () => {
      cancelled = true
      unsubscribeToken()
      unsubscribeStatus()
    }
  }, [state.status])

  // Re-read authoritative local encryption state whenever billing refreshes (launch, focus,
  // power resume, or memry://billing/complete).
  useEffect(() => {
    if (state.status !== 'authenticated') return undefined
    let cancelled = false
    const unsubscribe = subscribeToEvent(events.billingStatusChangedEvent, () => {
      if (cancelled) return
      void authService
        .getAccountInfo()
        .then((info) => {
          if (cancelled || !info.signedIn) return
          dispatch({
            type: 'ENCRYPTION_STATE_SYNCED',
            encryptionState: info.encryptionState ?? 'not-required',
            billingPlan: info.plan ?? null
          })
        })
        .catch(() => {})
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [state.status])

  useEffect(() => {
    return subscribeToEvent(events.syncLinkingFinalizedEvent, ({ deviceId, error }) => {
      if (deviceId) {
        dispatch({ type: 'LINKING_COMPLETED', deviceId })
      } else if (error) {
        dispatch({ type: 'SET_ERROR', error })
      }
    })
  }, [])

  const requestOtp = useCallback(
    async (email: string): Promise<{ expiresIn?: number }> => {
      cancelOAuth()
      dispatch({ type: 'SET_AUTHENTICATING' })
      try {
        const result = await authService.requestOtp({ email })
        if (!result.success) {
          throw new Error(
            extractErrorMessage(
              result.error,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSendVerificationCode')
            )
          )
        }
        dispatch({ type: 'OTP_REQUESTED', email })
        return { expiresIn: result.expiresIn }
      } catch (err) {
        trackRendererError('auth_otp_request_failed', err)
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSendVerificationCode')
        )
        dispatch({ type: 'SET_ERROR', error: message })
        throw new Error(message, { cause: err })
      }
    },
    [cancelOAuth]
  )

  const verifyOtp = useCallback(
    async (code: string): Promise<VerifyOtpResult> => {
      if (!state.email) throw new Error('No email set')
      try {
        const result = await authService.verifyOtp({ email: state.email, code })
        if (!result.success) {
          throw new Error(
            extractErrorMessage(
              result.error,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.invalidVerificationCode')
            )
          )
        }

        if (result.encryptionState === 'not-required') {
          const deviceId = result.deviceId ?? ''
          dispatch({
            type: 'OTP_VERIFIED',
            deviceId,
            needsRecoverySetup: false,
            encryptionState: 'not-required',
            openEncryptionPrompt: false
          })
          return {
            deviceId,
            needsRecoverySetup: false,
            needsRecoveryInput: false,
            encryptionState: 'not-required'
          }
        }

        if (result.encryptionState === 'setup-needed') {
          const deviceId = result.deviceId ?? ''
          dispatch({
            type: 'OTP_VERIFIED',
            deviceId,
            needsRecoverySetup: false,
            encryptionState: 'setup-needed',
            openEncryptionPrompt: true
          })
          return {
            deviceId,
            needsRecoverySetup: false,
            needsRecoveryInput: false,
            encryptionState: 'setup-needed'
          }
        }

        if (result.encryptionState === 'ready') {
          const deviceId = result.deviceId ?? ''
          dispatch({
            type: 'OTP_VERIFIED',
            deviceId,
            needsRecoverySetup: false,
            encryptionState: 'ready',
            openEncryptionPrompt: false
          })
          return {
            deviceId,
            needsRecoverySetup: false,
            needsRecoveryInput: false,
            encryptionState: 'ready'
          }
        }

        if (result.encryptionState === 'unlock-needed' || result.needsRecoveryInput) {
          dispatch({
            type: 'OTP_VERIFIED',
            deviceId: '',
            needsRecoverySetup: true,
            encryptionState: 'unlock-needed',
            openEncryptionPrompt: false
          })
          return {
            deviceId: '',
            needsRecoverySetup: true,
            needsRecoveryInput: true,
            encryptionState: 'unlock-needed'
          }
        }

        if (result.deviceId) {
          dispatch({
            type: 'OTP_VERIFIED',
            deviceId: result.deviceId,
            needsRecoverySetup: false,
            encryptionState: 'ready',
            openEncryptionPrompt: false
          })
          return {
            deviceId: result.deviceId,
            needsRecoverySetup: false,
            needsRecoveryInput: false,
            encryptionState: 'ready'
          }
        }

        dispatch({
          type: 'OTP_VERIFIED',
          deviceId: '',
          needsRecoverySetup: true,
          encryptionState: 'unlock-needed',
          openEncryptionPrompt: false
        })
        return {
          deviceId: '',
          needsRecoverySetup: true,
          needsRecoveryInput: true,
          encryptionState: 'unlock-needed'
        }
      } catch (err) {
        trackRendererError('auth_otp_verify_failed', err)
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'settings')('phaseI.errors.invalidVerificationCode')
        )
        dispatch({ type: 'SET_ERROR', error: message })
        throw new Error(message, { cause: err })
      }
    },
    [state.email]
  )

  const resendOtp = useCallback(async (): Promise<{ expiresIn?: number }> => {
    if (!state.email) throw new Error('No email set')
    try {
      const result = await authService.resendOtp({ email: state.email })
      if (!result.success) {
        throw new Error(
          extractErrorMessage(
            result.error,
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToResendCode')
          )
        )
      }
      return { expiresIn: result.expiresIn }
    } catch (err) {
      trackRendererError('auth_otp_resend_failed', err)
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToResendCode')
      )
      dispatch({ type: 'SET_ERROR', error: message })
      throw new Error(message, { cause: err })
    }
  }, [state.email])

  const setupFirstDevice = useCallback(
    async (input: {
      provider: 'google'
      oauthToken: string
      state: string
    }): Promise<SetupFirstDeviceResult | null> => {
      dispatch({ type: 'SET_AUTHENTICATING' })
      try {
        const result = await authService.setupFirstDevice(input)
        if (result.error) {
          const message = extractErrorMessage(
            result.error,
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSetUpDevice')
          )
          dispatch({ type: 'SET_ERROR', error: message })
          return { ...result, error: message }
        }
        applyFirstDeviceResult(result, false)
        return result
      } catch (err) {
        dispatch({
          type: 'SET_ERROR',
          error: extractErrorMessage(
            err,
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSetUpDevice')
          )
        })
        return null
      }
    },
    [applyFirstDeviceResult]
  )

  const confirmRecoveryPhrase = useCallback(async (): Promise<void> => {
    try {
      const result = await setupService.confirmRecoveryPhrase({ confirmed: true })
      if (!result.success) {
        throw new Error('Failed to confirm recovery phrase')
      }
      dispatch({ type: 'RECOVERY_CONFIRMED' })
    } catch (err) {
      trackRendererError('auth_recovery_confirm_failed', err)
      throw new Error(
        extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToConfirmRecoveryPhrase')
        ),
        { cause: err }
      )
    }
  }, [])

  const linkViaRecovery = useCallback(async (phrase: string): Promise<{ deviceId?: string }> => {
    try {
      const result = await authService.linkViaRecovery({ recoveryPhrase: phrase })
      if (!result.success) {
        throw new IpcFailureError(
          extractErrorMessage(
            result.error,
            getI18n().getFixedT(null, 'settings')('setup.recovery.failed')
          ),
          result.errorCode
        )
      }
      dispatch({ type: 'RECOVERY_LINKED', deviceId: result.deviceId ?? '' })
      return { deviceId: result.deviceId }
    } catch (err) {
      trackRendererError('auth_recovery_link_failed', err)
      // Re-wrapping here would otherwise drop the handler's code and leave
      // callers with nothing but localized display text to inspect (#1202).
      throw new IpcFailureError(
        extractErrorMessage(err, getI18n().getFixedT(null, 'settings')('setup.recovery.failed')),
        getIpcErrorCode(err)
      )
    }
  }, [])

  const linkingCompleted = useCallback((deviceId?: string) => {
    dispatch({ type: 'LINKING_COMPLETED', deviceId })
  }, [])

  const openEncryptionPrompt = useCallback(() => {
    dispatch({ type: 'OPEN_ENCRYPTION_PROMPT' })
  }, [])

  const dismissEncryptionPrompt = useCallback(() => {
    void authService.cancelEncryptionSetup().catch(() => {})
    dispatch({ type: 'DISMISS_ENCRYPTION_PROMPT' })
  }, [])

  const markEncryptionReady = useCallback(
    (deviceId?: string, options?: { keepPromptOpen?: boolean }) => {
      dispatch({
        type: 'MARK_ENCRYPTION_READY',
        deviceId,
        keepPromptOpen: options?.keepPromptOpen
      })
    },
    []
  )

  const markEncryptionUnlockNeeded = useCallback(() => {
    dispatch({ type: 'MARK_ENCRYPTION_UNLOCK_NEEDED' })
  }, [])

  const refreshAccountEncryptionState = useCallback(async (): Promise<EncryptionState | null> => {
    try {
      const info = await authService.getAccountInfo()
      if (!info.signedIn) return null
      const encryptionState = info.encryptionState ?? 'not-required'
      dispatch({
        type: 'ENCRYPTION_STATE_SYNCED',
        encryptionState,
        billingPlan: info.plan ?? null
      })
      return encryptionState
    } catch {
      return null
    }
  }, [])

  const clearError = useCallback(() => {
    dispatch({ type: 'CLEAR_ERROR' })
  }, [])

  const logout = useCallback(async (): Promise<void> => {
    cancelOAuth()
    try {
      const { keychainWarning } = await authService.logout()
      // Signed out either way; the entries the keychain kept are the user's to remove.
      if (keychainWarning) toast.warning(keychainWarning)
    } finally {
      dispatch({ type: 'RESET_AUTH' })
    }
  }, [cancelOAuth])

  const resetAuthState = useCallback(() => {
    cancelOAuth()
    dispatch({ type: 'RESET_AUTH' })
  }, [cancelOAuth])

  const setWizardStep = useCallback((step: WizardStep, data?: WizardData) => {
    dispatch({ type: 'WIZARD_SET_STEP', step, data })
  }, [])

  const setWizardError = useCallback((error: string) => {
    dispatch({ type: 'WIZARD_SET_ERROR', error })
  }, [])

  const clearWizardError = useCallback(() => {
    dispatch({ type: 'WIZARD_CLEAR_ERROR' })
  }, [])

  const resetWizard = useCallback(() => {
    cancelOAuth()
    dispatch({ type: 'WIZARD_RESET' })
  }, [cancelOAuth])

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      requestOtp,
      verifyOtp,
      resendOtp,
      oauthSession,
      isOAuthBusy,
      initOAuth,
      retryOAuth,
      cancelOAuth,
      setupFirstDevice,
      confirmRecoveryPhrase,
      linkViaRecovery,
      linkingCompleted,
      openEncryptionPrompt,
      dismissEncryptionPrompt,
      markEncryptionReady,
      markEncryptionUnlockNeeded,
      refreshAccountEncryptionState,
      logout,
      clearError,
      resetAuthState,
      setWizardStep,
      setWizardError,
      clearWizardError,
      resetWizard
    }),
    [
      state,
      requestOtp,
      verifyOtp,
      resendOtp,
      oauthSession,
      isOAuthBusy,
      initOAuth,
      retryOAuth,
      cancelOAuth,
      setupFirstDevice,
      confirmRecoveryPhrase,
      linkViaRecovery,
      linkingCompleted,
      openEncryptionPrompt,
      dismissEncryptionPrompt,
      markEncryptionReady,
      markEncryptionUnlockNeeded,
      refreshAccountEncryptionState,
      logout,
      clearError,
      resetAuthState,
      setWizardStep,
      setWizardError,
      clearWizardError,
      resetWizard
    ]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
