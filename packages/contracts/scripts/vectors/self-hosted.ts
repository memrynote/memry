import { VerifyOtpResponseSchema } from '../../src/auth-api'
import { UploadInitRequestSchema } from '../../src/blob-api'
import { InitiateLinkingResponseSchema } from '../../src/linking-api'
import {
  PRIVATE_LINK_PREFIX,
  SelfHostedAccessResponseSchema,
  SelfHostedConnectionLinkSchema,
  SelfHostedEnrollmentErrorSchema,
  SelfHostedIdentitySchema,
  SelfHostedLoginRequestSchema,
  SelfHostedLoginResponseSchema,
  SelfHostedUploadInitRequestSchema,
  readSelfHostedInvitation
} from '../../src/self-hosted'
import { RecordChangesResponseSchema, SyncStatusSchema } from '../../src/sync-api'

export function buildSelfHosted() {
  const server = SelfHostedIdentitySchema.parse({
    origin: 'https://a.example:8443',
    instanceId: '11111111-1111-4111-8111-111111111111',
    generation: '22222222-2222-4222-8222-222222222222'
  })
  const userId = 'owner-1'
  const vaultId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const connection = 'memry://connect?origin=https%3A%2F%2Fa.example%3A8443'
  const now = 1_800_000_000
  function unsignedSetupToken(jti: string) {
    const claims = { sub: userId, type: 'setup', jti, exp: now + 300 }
    return `<example>.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`
  }

  const login = SelfHostedLoginRequestSchema.parse({
    credential: '0'.repeat(64),
    sessionNonce: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    devicePublicKey: Buffer.alloc(32, 1).toString('base64')
  })
  const configured = { userId, encryptionKeyState: 'configured' }
  const upload = { attachmentId: 'file-1', totalSize: 128, chunkCount: 1 }
  const { expiresAt, sessionId, linkingSecret } = InitiateLinkingResponseSchema.parse({
    sessionId: '33333333-3333-4333-8333-333333333333',
    expiresAt: now + 300,
    linkingSecret: Buffer.alloc(32, 2).toString('base64')
  })
  const link = {
    sessionId,
    ephemeralPublicKey: Buffer.alloc(32, 3).toString('base64'),
    linkingSecret
  }
  const invitation = PRIVATE_LINK_PREFIX + JSON.stringify({ server, userId, expiresAt, link })
  const opened = readSelfHostedInvitation(invitation, { server, userId }, now)
  if (typeof opened === 'string') throw new Error(opened)

  const peers = {
    current: server,
    'wrong-origin': { ...server, origin: 'https://b.example:8443' },
    replaced: { ...server, instanceId: '44444444-4444-4444-8444-444444444444' },
    restored: { ...server, generation: '55555555-5555-4555-8555-555555555555' }
  }
  return {
    meta: { spec: 'self-hosted/protocol.md', now },
    cloud: {
      legacy: VerifyOtpResponseSchema.parse({
        success: true,
        setupToken: unsignedSetupToken('legacy')
      }),
      paid: VerifyOtpResponseSchema.parse({
        ...configured,
        success: true,
        isPaid: true,
        setupToken: unsignedSetupToken('paid')
      }),
      invitation: JSON.stringify({
        sessionId,
        ephemeralPublicKey: link.ephemeralPublicKey,
        linkingSecret,
        expiresAt
      }),
      upload: UploadInitRequestSchema.parse({ ...upload, filename: 'example.pdf' })
    },
    private: {
      connection,
      proposedOrigin: SelfHostedConnectionLinkSchema.parse(connection),
      server,
      missingGeneration: { origin: server.origin, instanceId: server.instanceId },
      extendedIdentity: { ...server, futureField: true },
      login,
      claimed: SelfHostedLoginResponseSchema.parse({
        userId,
        setupToken: unsignedSetupToken('claim'),
        encryptionKeyState: 'unconfigured'
      }),
      returning: SelfHostedLoginResponseSchema.parse({
        ...configured,
        setupToken: unsignedSetupToken('return')
      }),
      access: SelfHostedAccessResponseSchema.parse({ ...configured, access: 'self-hosted' }),
      expired: SelfHostedEnrollmentErrorSchema.parse({
        error: { code: 'AUTH_CREDENTIAL_EXPIRED', message: 'Request a new credential.' }
      }),
      invitation,
      expiresAt,
      upload: SelfHostedUploadInitRequestSchema.parse({ ...upload, filename: 'attachment' })
    },
    binding: { userId, vaultId, server, cursor: 90 },
    peers: Object.entries(peers).map(([expected, peer]) => ({
      server: peer,
      userId,
      vaultId,
      expected
    })),
    restore: {
      snapshotCursor: 40,
      changes: RecordChangesResponseSchema.parse({
        items: [
          { id: 'new-task', type: 'task', version: 1, modifiedAt: now, size: 128, serverCursor: 41 }
        ],
        deleted: [],
        hasMore: false,
        nextCursor: 41
      })
    },
    olderApp: {
      client: 'ios/1.0.0+7',
      status: SyncStatusSchema.parse({
        connected: true,
        pendingItems: 1,
        serverTime: now,
        clientPolicy: { platform: 'ios', writesEnabled: true, minWriteVersion: '1.1.0' }
      }),
      write: {
        status: 426,
        error: { code: 'CLIENT_UPGRADE_REQUIRED', message: 'Update to 1.1.0.', minVersion: '1.1.0' }
      }
    }
  }
}
