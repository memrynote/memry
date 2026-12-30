import { jwtVerify, type JWTPayload } from 'jose'
import type { SelfHostedIdentity } from '@memry/contracts/self-hosted'
import { AppError, ErrorCodes } from './errors'
import { getPublicKey } from './jwt-keys'

const REQUIRED_ISSUER = 'memry-sync'
const REQUIRED_AUDIENCE = 'memry-client'
const ALLOWED_ALGORITHM = 'EdDSA'

export class JwtKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JwtKeyError'
  }
}

export interface JwtClaims {
  userId: string
  deviceId: string
  exp: number
  registrationId?: string
}

export function checkTokenScope(payload: JWTPayload, identity?: SelfHostedIdentity) {
  if (!identity) return
  if (payload.instance_id !== identity.instanceId) {
    throw new AppError(ErrorCodes.INSTANCE_MISMATCH, 'Wrong instance', 409)
  }
  if (payload.generation !== identity.generation) {
    throw new AppError(ErrorCodes.INSTANCE_RESTORED, 'Sign in after restore', 409)
  }
}

export async function verifyAccessToken(
  token: string,
  publicKeyPem: string,
  identity?: SelfHostedIdentity
): Promise<JwtClaims> {
  let publicKey: CryptoKey
  try {
    publicKey = await getPublicKey(publicKeyPem)
  } catch (err) {
    throw new JwtKeyError(err instanceof Error ? err.message : 'Invalid key configuration')
  }

  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: [ALLOWED_ALGORITHM],
    issuer: REQUIRED_ISSUER,
    audience: REQUIRED_AUDIENCE
  })

  if (payload.type !== 'access') {
    throw new Error('Invalid token type')
  }

  const userId = payload.sub
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
  const deviceId = payload.device_id as string | undefined

  if (!userId || !deviceId) {
    throw new Error('Token missing required claims')
  }

  checkTokenScope(payload, identity)
  return {
    userId,
    deviceId,
    exp: payload.exp!,
    ...(typeof payload.registration_id === 'string' && { registrationId: payload.registration_id })
  }
}
