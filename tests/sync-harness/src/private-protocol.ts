import {
  DeviceRegisterRequestSchema,
  DeviceRegisterResponseSchema,
  FirstDeviceSetupRequestSchema,
  RecoveryDataResponseSchema,
  RenewSetupTokenResponseSchema,
  type FirstDeviceSetupRequest
} from '@memry/contracts/auth-api'
import {
  compareSelfHostedIdentity,
  SelfHostedAccessResponseSchema,
  SelfHostedIdentitySchema,
  SelfHostedOriginSchema,
  SelfHostedLoginRequestSchema,
  SelfHostedLoginResponseSchema,
  type SelfHostedIdentity
} from '@memry/contracts/self-hosted'
import { decodeJwt } from 'jose'
import sodium from 'libsodium-wrappers-sumo'
import { generateSigningKeypair, initCrypto } from './crypto.js'
import { recoverVaultKey } from './private-recovery.js'

export class PrivateProtocolError extends Error {
  constructor(
    route: string,
    readonly status: number,
    readonly code: string | undefined
  ) {
    super(`${route} returned HTTP ${status}${code ? ` (${code})` : ''}`)
  }
}

async function request(
  origin: string,
  route: string,
  body?: unknown,
  token?: string
): Promise<unknown> {
  const response = await fetch(`${origin}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` })
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  })
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null)
    const error =
      payload && typeof payload === 'object' && 'error' in payload ? payload.error : null
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    throw new PrivateProtocolError(
      route,
      response.status,
      typeof code === 'string' && /^[A-Z][A-Z_0-9]{0,63}$/.test(code) ? code : undefined
    )
  }
  return response.json()
}

/** Anonymous discovery. The test must confirm this identity before starting enrollment. */
export async function readPrivateIdentity(origin: string): Promise<SelfHostedIdentity> {
  const url = new URL(SelfHostedOriginSchema.parse(origin))
  if (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') {
    throw new Error('Private protocol tests require a literal HTTPS loopback address')
  }
  const identity = SelfHostedIdentitySchema.parse(await request(origin, '/auth/instance'))
  if (identity.origin !== origin) throw new Error('Private server returned the wrong origin')
  return identity
}

type PendingLogin = Awaited<ReturnType<PrivateProtocolDriver['exchangeOperatorCredential']>>

/** Real wire requests for #8577 and #8578. The #8569 prototype cannot enroll devices. */
export class PrivateProtocolDriver {
  private readonly pinned: SelfHostedIdentity

  constructor(confirmed: SelfHostedIdentity) {
    this.pinned = SelfHostedIdentitySchema.parse(confirmed)
  }

  private async checkTarget(expected = this.pinned): Promise<void> {
    if (compareSelfHostedIdentity(this.pinned, expected) !== 'current') {
      throw new Error('Pending login belongs to another private target')
    }
    const observed = await readPrivateIdentity(this.pinned.origin)
    const relation = compareSelfHostedIdentity(this.pinned, observed)
    if (relation !== 'current') throw new Error(`Private login target is ${relation}`)
  }

  /** Get the credential from `memry-sync login`, out of band. Never retry this exchange. */
  async exchangeOperatorCredential(
    credential: string,
    device?: ReturnType<typeof generateSigningKeypair>
  ) {
    await this.checkTarget()
    await initCrypto()
    const { publicKey, secretKey } = device ?? generateSigningKeypair()
    const login = SelfHostedLoginRequestSchema.parse({
      credential,
      sessionNonce: crypto.randomUUID(),
      devicePublicKey: Buffer.from(publicKey).toString('base64')
    })
    const grant = SelfHostedLoginResponseSchema.parse(
      await request(this.pinned.origin, '/auth/operator', login)
    )
    return {
      server: { ...this.pinned },
      grant,
      sessionNonce: login.sessionNonce,
      devicePublicKey: login.devicePublicKey,
      signingSecretKey: secretKey
    }
  }

  async recoveryInfo(login: PendingLogin) {
    await this.checkTarget(login.server)
    return RecoveryDataResponseSchema.parse(
      await request(this.pinned.origin, '/auth/recovery-info', undefined, login.grant.setupToken)
    )
  }

  private async challenge(login: PendingLogin) {
    await this.checkTarget(login.server)
    const { setupToken } = login.grant
    const { jti } = decodeJwt(setupToken)
    if (!jti) throw new Error('Setup grant has no challenge ID')
    await initCrypto()
    const challengeNonce = crypto.randomUUID()
    const signature = sodium.crypto_sign_detached(
      `${challengeNonce}:${jti}`,
      login.signingSecretKey
    )
    return { challengeNonce, challengeSignature: Buffer.from(signature).toString('base64') }
  }

  async renew(login: PendingLogin) {
    const result = RenewSetupTokenResponseSchema.parse(
      await request(this.pinned.origin, '/auth/setup-token/renew', {
        setupToken: login.grant.setupToken,
        ...(await this.challenge(login))
      })
    )
    if (!result.success) throw new Error('Setup renewal failed')
    return { ...login, grant: { ...login.grant, setupToken: result.setupToken } }
  }

  async registerDevice(login: PendingLogin) {
    if (login.grant.encryptionKeyState !== 'unconfigured') throw new Error('Unlock required')
    return this.register(login)
  }

  async recoverDevice(login: PendingLogin, phrase: string) {
    if (login.grant.encryptionKeyState !== 'configured') throw new Error('No key configured')
    const info = await this.recoveryInfo(login)
    if (info.encryptionKeyState !== 'configured') throw new Error('Key state changed')
    const vaultKey = recoverVaultKey(phrase, info)
    try {
      return { ...(await this.register(login)), vaultKey }
    } catch (error) {
      vaultKey.fill(0)
      throw error
    }
  }

  private async register(login: PendingLogin) {
    const { setupToken } = login.grant
    const body = DeviceRegisterRequestSchema.parse({
      name: 'Private sync harness',
      platform: 'linux',
      appVersion: '1.0.0',
      authPublicKey: login.devicePublicKey,
      ...(await this.challenge(login)),
      sessionNonce: login.sessionNonce
    })
    const result = DeviceRegisterResponseSchema.parse(
      await request(this.pinned.origin, '/auth/devices', body, setupToken)
    )
    const { success, deviceId, accessToken, refreshToken } = result
    if (!success || !deviceId || !accessToken || !refreshToken) {
      throw new Error('/auth/devices did not return a device session')
    }
    return { deviceId, accessToken, refreshToken }
  }

  async configureKey(
    accessToken: string,
    key: Pick<FirstDeviceSetupRequest, 'kdfSalt' | 'keyVerifier'>
  ) {
    await this.checkTarget()
    const body = FirstDeviceSetupRequestSchema.parse({ ...key, confirmed: true })
    await request(this.pinned.origin, '/auth/setup', body, accessToken)
  }

  async keyVerifier(accessToken: string) {
    await this.checkTarget()
    return RecoveryDataResponseSchema.parse(
      await request(this.pinned.origin, '/auth/key-verifier', undefined, accessToken)
    )
  }

  async access(accessToken: string) {
    await this.checkTarget()
    return SelfHostedAccessResponseSchema.parse(
      await request(this.pinned.origin, '/auth/access', undefined, accessToken)
    )
  }
}
