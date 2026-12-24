import type { EncryptionState } from '@memry/contracts/ipc-auth'

export type PendingEncryptionAction = 'setup-needed' | 'unlock-needed'

export function pendingEncryptionAction(state: EncryptionState): PendingEncryptionAction | null {
  return state === 'setup-needed' || state === 'unlock-needed' ? state : null
}

export type AuthStatus =
  | 'idle'
  | 'checking'
  | 'unauthenticated'
  | 'authenticating'
  | 'authenticated'
  | 'error'

export interface WizardVaultSummary {
  vaultUuid: string
  /** Opened on this device from the approver's sealed name; absent when none opened. */
  name?: string | null
  itemCount?: number
  createdAt?: number | null
}

export type WizardStep =
  | 'idle'
  | 'sign-in'
  | 'otp-verification'
  | 'recovery-display'
  | 'recovery-confirm'
  | 'recovery-input'
  | 'linking-choice'
  | 'linking-scan'
  | 'linking-pending'
  | 'linking-vault-picker'

export interface WizardData {
  linkingSessionId?: string | null
  verificationCode?: string | null
  expiresAt?: number | null
  error?: string | null
  vaults?: WizardVaultSummary[] | null
}

export interface AuthState {
  status: AuthStatus
  email: string | null
  deviceId: string | null
  error: string | null
  needsRecoverySetup: boolean
  encryptionState: EncryptionState
  billingPlan: string | null
  encryptionPromptOpen: boolean
  encryptionPromptDismissedForSession: boolean
  wizardStep: WizardStep
  wizardLinkingSessionId: string | null
  wizardVerificationCode: string | null
  wizardVaults: WizardVaultSummary[] | null
  wizardExpiresAt: number | null
  wizardError: string | null
}

export interface VerifyOtpResult {
  deviceId: string
  needsRecoverySetup: boolean
  needsRecoveryInput: boolean
  encryptionState?: EncryptionState
}

export type AuthAction =
  | { type: 'CHECK_START' }
  | {
      type: 'CHECK_AUTHENTICATED'
      deviceId: string
      email?: string
      encryptionState?: EncryptionState
      billingPlan?: string | null
      openEncryptionPrompt?: boolean
    }
  | {
      type: 'CHECK_RECOVERY_PENDING'
      deviceId: string
      email?: string
      encryptionState?: EncryptionState
      billingPlan?: string | null
    }
  | { type: 'CHECK_UNAUTHENTICATED' }
  | { type: 'EMAIL_RESTORED'; email: string }
  | { type: 'OTP_REQUESTED'; email: string }
  | {
      type: 'OTP_VERIFIED'
      deviceId: string
      needsRecoverySetup: boolean
      encryptionState?: EncryptionState
      billingPlan?: string | null
      openEncryptionPrompt?: boolean
    }
  | { type: 'RECOVERY_CONFIRMED' }
  | { type: 'RECOVERY_LINKED'; deviceId: string }
  | { type: 'LINKING_COMPLETED'; deviceId?: string }
  | { type: 'LINKING_FAILED'; error: string }
  | {
      type: 'ENCRYPTION_STATE_SYNCED'
      encryptionState: EncryptionState
      billingPlan: string | null
    }
  | { type: 'OPEN_ENCRYPTION_PROMPT' }
  | { type: 'DISMISS_ENCRYPTION_PROMPT' }
  | { type: 'MARK_ENCRYPTION_READY'; deviceId?: string; keepPromptOpen?: boolean }
  | { type: 'MARK_ENCRYPTION_UNLOCK_NEEDED' }
  | { type: 'SET_ERROR'; error: string }
  | { type: 'CLEAR_ERROR' }
  | { type: 'RESET_AUTH' }
  | { type: 'SET_AUTHENTICATING' }
  | { type: 'WIZARD_SET_STEP'; step: WizardStep; data?: WizardData }
  | { type: 'WIZARD_SET_ERROR'; error: string }
  | { type: 'WIZARD_CLEAR_ERROR' }
  | { type: 'WIZARD_RESET' }

const WIZARD_IDLE_FIELDS = {
  wizardStep: 'idle' as const,
  wizardLinkingSessionId: null,
  wizardVerificationCode: null,
  wizardVaults: null,
  wizardExpiresAt: null,
  wizardError: null
}

export const initialState: AuthState = {
  status: 'idle',
  email: null,
  deviceId: null,
  error: null,
  needsRecoverySetup: false,
  encryptionState: 'not-required',
  billingPlan: null,
  encryptionPromptOpen: false,
  encryptionPromptDismissedForSession: false,
  ...WIZARD_IDLE_FIELDS
}

export const authReducer = (state: AuthState, action: AuthAction): AuthState => {
  switch (action.type) {
    case 'CHECK_START':
      return { ...state, status: 'checking', error: null }
    case 'CHECK_AUTHENTICATED':
      return {
        ...state,
        status: 'authenticated',
        deviceId: action.deviceId,
        email: action.email ?? state.email,
        encryptionState: action.encryptionState ?? state.encryptionState,
        billingPlan: action.billingPlan !== undefined ? action.billingPlan : state.billingPlan,
        encryptionPromptOpen: action.openEncryptionPrompt ?? state.encryptionPromptOpen,
        error: null,
        ...WIZARD_IDLE_FIELDS
      }
    case 'CHECK_RECOVERY_PENDING':
      return {
        ...state,
        status: 'authenticating',
        deviceId: action.deviceId,
        email: action.email ?? state.email,
        needsRecoverySetup: true,
        encryptionState: action.encryptionState ?? state.encryptionState,
        billingPlan: action.billingPlan !== undefined ? action.billingPlan : state.billingPlan,
        encryptionPromptOpen: false,
        wizardStep: 'recovery-display',
        error: null
      }
    case 'CHECK_UNAUTHENTICATED':
      return { ...state, status: 'unauthenticated', wizardStep: 'sign-in', error: null }
    case 'EMAIL_RESTORED':
      return state.status === 'authenticated' && !state.email
        ? { ...state, email: action.email }
        : state
    case 'SET_AUTHENTICATING':
      return { ...state, status: 'authenticating', error: null }
    case 'OTP_REQUESTED':
      return { ...state, email: action.email, error: null }
    case 'OTP_VERIFIED':
      return {
        ...state,
        status: action.needsRecoverySetup ? 'authenticating' : 'authenticated',
        deviceId: action.deviceId,
        needsRecoverySetup: action.needsRecoverySetup,
        encryptionState: action.encryptionState ?? state.encryptionState,
        billingPlan: action.billingPlan !== undefined ? action.billingPlan : state.billingPlan,
        encryptionPromptOpen: action.openEncryptionPrompt ?? false,
        encryptionPromptDismissedForSession: action.openEncryptionPrompt
          ? false
          : state.encryptionPromptDismissedForSession,
        error: null,
        ...(!action.needsRecoverySetup && WIZARD_IDLE_FIELDS)
      }
    case 'RECOVERY_CONFIRMED':
      return {
        ...state,
        status: 'authenticated',
        needsRecoverySetup: false,
        encryptionState: 'ready',
        encryptionPromptOpen: false,
        encryptionPromptDismissedForSession: false,
        ...WIZARD_IDLE_FIELDS
      }
    case 'RECOVERY_LINKED':
      return {
        ...state,
        status: 'authenticated',
        deviceId: action.deviceId,
        needsRecoverySetup: false,
        encryptionState: 'ready',
        encryptionPromptOpen: false,
        encryptionPromptDismissedForSession: false,
        error: null,
        ...WIZARD_IDLE_FIELDS
      }
    case 'LINKING_COMPLETED':
      return {
        ...state,
        status: 'authenticated',
        deviceId: action.deviceId ?? state.deviceId,
        needsRecoverySetup: false,
        encryptionState: 'ready',
        encryptionPromptOpen: false,
        encryptionPromptDismissedForSession: false,
        error: null,
        ...WIZARD_IDLE_FIELDS
      }
    case 'LINKING_FAILED':
      return state.status === 'authenticated'
        ? { ...state, error: action.error }
        : { ...state, error: action.error, status: 'error' }
    case 'ENCRYPTION_STATE_SYNCED': {
      const prev = state.encryptionState
      const next = action.encryptionState
      if (!pendingEncryptionAction(next)) {
        // Keep the post-setup Done/QR step visible if this device just finished setup and a
        // trailing billing refresh confirmed `ready`.
        const keepDoneOpen = prev === 'ready' && next === 'ready' && state.encryptionPromptOpen
        return {
          ...state,
          encryptionState: next,
          billingPlan: action.billingPlan,
          encryptionPromptOpen: keepDoneOpen,
          encryptionPromptDismissedForSession: false
        }
      }
      const upgradedFromFree = prev === 'not-required'
      const dismissed = upgradedFromFree ? false : state.encryptionPromptDismissedForSession
      return {
        ...state,
        encryptionState: next,
        billingPlan: action.billingPlan,
        encryptionPromptDismissedForSession: dismissed,
        encryptionPromptOpen: dismissed ? state.encryptionPromptOpen : true
      }
    }
    case 'OPEN_ENCRYPTION_PROMPT':
      return { ...state, encryptionPromptOpen: true }
    case 'DISMISS_ENCRYPTION_PROMPT':
      return {
        ...state,
        encryptionPromptOpen: false,
        encryptionPromptDismissedForSession: true
      }
    case 'MARK_ENCRYPTION_READY':
      return {
        ...state,
        deviceId: action.deviceId ?? state.deviceId,
        encryptionState: 'ready',
        encryptionPromptOpen: action.keepPromptOpen ? state.encryptionPromptOpen : false,
        encryptionPromptDismissedForSession: false
      }
    case 'MARK_ENCRYPTION_UNLOCK_NEEDED':
      return {
        ...state,
        encryptionState: 'unlock-needed',
        encryptionPromptOpen: true,
        encryptionPromptDismissedForSession: false
      }
    case 'SET_ERROR':
      return { ...state, error: action.error, status: 'error' }
    case 'CLEAR_ERROR':
      return {
        ...state,
        error: null,
        status: state.status === 'error' ? 'unauthenticated' : state.status
      }
    case 'RESET_AUTH':
      return { ...initialState, status: 'unauthenticated', wizardStep: 'sign-in' }
    case 'WIZARD_SET_STEP':
      return {
        ...state,
        wizardStep: action.step,
        wizardError: null,
        ...(action.data?.linkingSessionId !== undefined && {
          wizardLinkingSessionId: action.data.linkingSessionId
        }),
        ...(action.data?.verificationCode !== undefined && {
          wizardVerificationCode: action.data.verificationCode
        }),
        ...(action.data?.vaults !== undefined && {
          wizardVaults: action.data.vaults
        }),
        ...(action.data?.expiresAt !== undefined && {
          wizardExpiresAt: action.data.expiresAt
        })
      }
    case 'WIZARD_SET_ERROR':
      return { ...state, wizardError: action.error }
    case 'WIZARD_CLEAR_ERROR':
      return { ...state, wizardError: null }
    case 'WIZARD_RESET':
      return { ...state, ...WIZARD_IDLE_FIELDS }
    default:
      return state
  }
}
