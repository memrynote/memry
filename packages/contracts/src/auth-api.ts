import { z } from 'zod'

export const RequestOtpRequestSchema = z.object({
  email: z.email()
})

export const VerifyOtpRequestSchema = z.object({
  email: z.email(),
  code: z.string().regex(/^\d{6}$/),
  sessionNonce: z.string().min(1).optional(),
  // Ed25519 public key of the device that will redeem the setup token. Binds
  // renewal (POST /auth/setup-token/renew) to this key so a leaked setup token
  // on its own is never renewable. Optional: clients that omit it get exactly
  // today's behaviour — one non-renewable 5-minute token.
  devicePublicKey: z.string().min(1).max(128).optional()
})

export const ResendOtpRequestSchema = z.object({
  email: z.email()
})

/**
 * Chapter 02 §2.3.4. Only iOS sends it. Absent or null means unknown, and a
 * reader falls back to `platform`. It is a separate field because older
 * clients parse `platform` strictly.
 */
export const DeviceFormFactorSchema = z.enum(['phone', 'tablet'])

export const DeviceRegisterRequestSchema = z.object({
  name: z.string().min(1).max(255),
  platform: z.enum(['macos', 'windows', 'linux', 'ios', 'android', 'web']),
  // A value from a newer client that this server does not know reads as
  // absent, so display metadata can never fail a registration.
  formFactor: DeviceFormFactorSchema.optional().catch(undefined),
  osVersion: z.string().optional(),
  appVersion: z.string().min(1),
  authPublicKey: z.string().min(1),
  challengeSignature: z.string().min(1),
  challengeNonce: z.string().min(1),
  sessionNonce: z.string().min(1).optional(),
  vaultId: z.string().min(1).max(128).optional()
})

/**
 * Whether an account has a confirmed or in-use E2EE recovery key.
 * A legacy free account with an unconfirmed key and zero synced cloud data
 * reports `'unconfigured'` so paid activation can safely replace it once.
 */
export const EncryptionKeyStateSchema = z.enum(['unconfigured', 'configured'])

export const FirstDeviceSetupRequestSchema = z.object({
  kdfSalt: z.string().min(1),
  keyVerifier: z.string().min(1),
  /**
   * Set to `true` when the client explicitly confirmed a recovery key on paid
   * activation. Stamps `key_confirmed_at` and may atomically replace a legacy
   * unconfirmed key only when zero synced cloud rows exist.
   */
  confirmed: z.boolean().optional()
})

export const RefreshTokenRequestSchema = z.object({
  refreshToken: z.string().min(1)
})

export const OAuthCallbackSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
  sessionNonce: z.string().min(1).optional(),
  devicePublicKey: z.string().min(1).max(128).optional()
})

/**
 * Native OAuth: the client did the whole dance with the provider's own SDK and
 * arrives holding an ID token, so there is no authorization code to exchange
 * and no redirect_uri to police. This exists because iOS has no 127.0.0.1
 * loopback for the desktop flow and a custom scheme is worse than the native
 * sheet on every axis a user can feel.
 */
export const NativeOAuthSchema = z.object({
  idToken: z.string().min(1).max(4096),
  sessionNonce: z.string().min(1).optional(),
  devicePublicKey: z.string().min(1).max(128).optional()
})

/**
 * Renew a setup token that ran out while the user was away finding their
 * recovery phrase. Proof of possession of the committed device key — not mere
 * possession of the (expired) token — is what authorises the new one.
 */
export const RenewSetupTokenRequestSchema = z.object({
  setupToken: z.string().min(1),
  challengeNonce: z.string().min(1).max(128),
  challengeSignature: z.string().min(1).max(256)
})

export const RenewSetupTokenResponseSchema = z.object({
  success: z.boolean(),
  setupToken: z.string().min(1)
})

export const RequestOtpResponseSchema = z.object({
  success: z.boolean(),
  expiresIn: z.number().optional(),
  message: z.string().optional()
})

export const VerifyOtpResponseSchema = z.object({
  success: z.boolean(),
  accessToken: z.string().optional(),
  refreshToken: z.string().optional(),
  setupToken: z.string().optional(),
  userId: z.string().optional(),
  isNewUser: z.boolean().optional(),
  needsSetup: z.boolean().optional(),
  /** The account still lists this device's signing key. Absent from older servers. */
  knownDevice: z.boolean().optional(),
  /** Whether the account currently has an active paid sync entitlement. Absent from older servers. */
  isPaid: z.boolean().optional(),
  /** Resolved E2EE recovery key state. Absent from older servers. */
  encryptionKeyState: EncryptionKeyStateSchema.optional()
})

export const DeviceRegisterResponseSchema = z.object({
  success: z.boolean(),
  deviceId: z.string().optional(),
  accessToken: z.string().optional(),
  refreshToken: z.string().optional(),
  error: z.string().optional()
})

/** `GET /devices`, the account's live devices (chapter 02 §2.1.1). */
export const DeviceListResponseSchema = z.object({
  devices: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      platform: z.string(),
      formFactor: DeviceFormFactorSchema.nullable().optional(),
      appVersion: z.string().nullable().optional(),
      lastSyncAt: z.number().nullable(),
      createdAt: z.number(),
      updatedAt: z.number()
    })
  )
})

export const OAuthCallbackResponseSchema = z.object({
  success: z.boolean(),
  isNewUser: z.boolean().optional(),
  needsSetup: z.boolean().optional(),
  /** The account still lists this device's signing key. Absent from older servers. */
  knownDevice: z.boolean().optional(),
  /** Whether the account currently has an active paid sync entitlement. Absent from older servers. */
  isPaid: z.boolean().optional(),
  /** Resolved E2EE recovery key state. Absent from older servers. */
  encryptionKeyState: EncryptionKeyStateSchema.optional(),
  setupToken: z.string().optional()
})

export const RecoveryDataResponseSchema = z.object({
  kdfSalt: z.string(),
  keyVerifier: z.string(),
  /** Resolved E2EE recovery key state on `GET /auth/key-verifier`. Absent on older servers and unauthenticated recovery routes. */
  encryptionKeyState: EncryptionKeyStateSchema.optional()
})

export const RefreshTokenResponseSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number()
})

export const EmailChangeRequestSchema = z.object({
  newEmail: z.email()
})

export const EmailChangeVerifySchema = z.object({
  newEmail: z.email(),
  code: z.string().regex(/^\d{6}$/)
})

export const DeleteAccountRequestSchema = z.object({
  code: z.string().regex(/^\d{6}$/)
})

export type EmailChangeRequest = z.infer<typeof EmailChangeRequestSchema>
export type EmailChangeVerify = z.infer<typeof EmailChangeVerifySchema>
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>

export type EncryptionKeyState = z.infer<typeof EncryptionKeyStateSchema>
export type RequestOtpRequest = z.infer<typeof RequestOtpRequestSchema>
export type VerifyOtpRequest = z.infer<typeof VerifyOtpRequestSchema>
export type ResendOtpRequest = z.infer<typeof ResendOtpRequestSchema>
export type DeviceRegisterRequest = z.infer<typeof DeviceRegisterRequestSchema>
export type FirstDeviceSetupRequest = z.infer<typeof FirstDeviceSetupRequestSchema>
export type RefreshTokenRequest = z.infer<typeof RefreshTokenRequestSchema>
export type OAuthCallback = z.infer<typeof OAuthCallbackSchema>
export type RequestOtpResponse = z.infer<typeof RequestOtpResponseSchema>
export type VerifyOtpResponse = z.infer<typeof VerifyOtpResponseSchema>
export type DeviceRegisterResponse = z.infer<typeof DeviceRegisterResponseSchema>
export type DeviceFormFactor = z.infer<typeof DeviceFormFactorSchema>
export type DeviceListResponse = z.infer<typeof DeviceListResponseSchema>
export type OAuthCallbackResponse = z.infer<typeof OAuthCallbackResponseSchema>
export type RecoveryDataResponse = z.infer<typeof RecoveryDataResponseSchema>
export type RefreshTokenResponse = z.infer<typeof RefreshTokenResponseSchema>
