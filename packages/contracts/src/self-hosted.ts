import { z } from 'zod'

import { EncryptionKeyStateSchema } from './auth-api'
import { UploadInitRequestSchema } from './blob-api'

export const SelfHostedOriginSchema = z
  .string()
  .max(300)
  .refine((value) => {
    if (!value.startsWith('https://') || !URL.canParse(value)) return false
    const url = new URL(value)
    if (url.origin !== value || url.port === '0') return false
    const host = url.hostname
    return (
      host.startsWith('[') ||
      (host.length <= 253 &&
        host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    )
  })

const connectPrefix = 'memry://connect?origin='

export const SelfHostedConnectionLinkSchema = z
  .string()
  .max(1024)
  .transform((value) => {
    try {
      const origin = decodeURIComponent(value.slice(connectPrefix.length))
      return value === connectPrefix + encodeURIComponent(origin) ? origin : null
    } catch {
      return null
    }
  })
  .pipe(SelfHostedOriginSchema)

const id = z.uuidv4().refine((value) => value === value.toLowerCase())
const keyBytes = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/)
const userId = z.string().min(1)

export const SelfHostedIdentitySchema = z.object({
  origin: SelfHostedOriginSchema,
  instanceId: id,
  generation: id
})

export type SelfHostedIdentity = z.infer<typeof SelfHostedIdentitySchema>

export function compareSelfHostedIdentity(
  pinned: SelfHostedIdentity,
  observed: SelfHostedIdentity
) {
  if (pinned.origin !== observed.origin) return 'wrong-origin'
  if (pinned.instanceId !== observed.instanceId) return 'replaced'
  if (pinned.generation !== observed.generation) return 'restored'
  return 'current'
}

export const SelfHostedLoginRequestSchema = z.object({
  credential: z.string().regex(/^[0-9a-f]{64}$/),
  sessionNonce: id,
  devicePublicKey: keyBytes
})

const ownerState = z.object({ userId, encryptionKeyState: EncryptionKeyStateSchema })

export const SelfHostedLoginResponseSchema = ownerState.extend({
  setupToken: z.string().min(1)
})

export const SelfHostedAccessResponseSchema = ownerState.extend({
  access: z.literal('self-hosted')
})

export const SelfHostedEnrollmentErrorSchema = z.object({
  error: z.object({
    code: z.enum([
      'AUTH_CREDENTIAL_INVALID',
      'AUTH_CREDENTIAL_EXPIRED',
      'AUTH_CREDENTIAL_USED',
      'INSTANCE_MISMATCH',
      'INSTANCE_RESTORED'
    ]),
    message: z.string().min(1)
  })
})

export const SelfHostedUploadInitRequestSchema = UploadInitRequestSchema.extend({
  filename: z.literal('attachment')
})

export const PRIVATE_LINK_PREFIX = 'MEMRY-PRIVATE-LINK/1 '

const invitation = z.object({
  server: SelfHostedIdentitySchema,
  userId,
  expiresAt: z.int().nonnegative(),
  link: z.unknown()
})

const linkFields = z.object({
  sessionId: z.guid(),
  ephemeralPublicKey: keyBytes,
  linkingSecret: keyBytes
})

export function readSelfHostedInvitation(
  payload: string,
  owner: { server: SelfHostedIdentity; userId: string },
  nowSeconds: number
) {
  if (!payload.startsWith(PRIVATE_LINK_PREFIX)) return 'wrong-format'
  let json: unknown
  try {
    json = JSON.parse(payload.slice(PRIVATE_LINK_PREFIX.length))
  } catch {
    return 'malformed'
  }
  const header = invitation.safeParse(json)
  if (!header.success) return 'malformed'
  const { server, userId: invitedUser, expiresAt, link } = header.data
  const identity = compareSelfHostedIdentity(owner.server, server)
  if (identity !== 'current') return identity
  if (invitedUser !== owner.userId) return 'wrong-owner'
  if (expiresAt < nowSeconds) return 'expired'
  const fields = linkFields.safeParse(link)
  if (!fields.success) return 'malformed'
  return { ...fields.data, expiresAt }
}
