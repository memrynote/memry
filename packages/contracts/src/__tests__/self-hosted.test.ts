import { describe, expect, it } from 'vitest'

import type examples from '../../test-vectors/self-hosted.json'
import { VerifyOtpResponseSchema } from '../auth-api'
import { UploadInitRequestSchema } from '../blob-api'
import {
  SelfHostedAccessResponseSchema,
  SelfHostedConnectionLinkSchema,
  SelfHostedEnrollmentErrorSchema,
  SelfHostedIdentitySchema,
  SelfHostedLoginRequestSchema,
  SelfHostedLoginResponseSchema,
  SelfHostedOriginSchema,
  SelfHostedUploadInitRequestSchema,
  compareSelfHostedIdentity,
  readSelfHostedInvitation
} from '../self-hosted'
import { RecordChangesResponseSchema, SyncStatusSchema } from '../sync-api'
import { loadVectorFile } from './vector-loader'

const {
  meta,
  cloud,
  private: local,
  binding,
  peers,
  restore,
  olderApp
} = loadVectorFile<typeof examples>('self-hosted.json')

describe('private server identity', () => {
  it('accepts only a canonical origin in the public link', () => {
    expect(SelfHostedConnectionLinkSchema.parse(local.connection)).toBe(local.server.origin)
    for (const suffix of ['&credential=x', '#secret', '&origin=https%3A%2F%2Fb.example', '%']) {
      expect(SelfHostedConnectionLinkSchema.safeParse(local.connection + suffix).success).toBe(
        false
      )
    }
    for (const host of ['localhost', '10.0.0.1', '[::1]:8443', 'xn--bcher-kva.example']) {
      expect(SelfHostedOriginSchema.safeParse('https://' + host).success).toBe(true)
    }
  })

  it.each([
    'http://10.0.0.1',
    'https://alice@a.example',
    'https://a.example/',
    'https://a.example/..',
    'https://a.example?',
    'https://a.example#',
    'https://A.example',
    'https://a.example.',
    'https://a.example:443',
    'https://a.example:0',
    'https://127.1',
    'https://a..example',
    'https://a.example\n'
  ])('refuses ambiguous or insecure %j', (origin) => {
    expect(SelfHostedIdentitySchema.safeParse({ ...local.server, origin }).success).toBe(false)
  })

  it('ignores additions but cannot restore without a generation', () => {
    expect(SelfHostedIdentitySchema.parse(local.extendedIdentity)).toEqual(local.server)
    expect(SelfHostedIdentitySchema.safeParse(local.missingGeneration).success).toBe(false)
  })

  it.each(peers)('checks the server even with the same user and vault: $expected', (peer) => {
    const observed = SelfHostedIdentitySchema.parse(peer.server)
    expect(compareSelfHostedIdentity(binding.server, observed)).toBe(peer.expected)
  })

  it.each(peers.filter((peer) => peer.expected !== 'current'))(
    'refuses an invitation before checking its secret: $expected',
    (peer) => {
      expect(readSelfHostedInvitation(local.invitation, peer, meta.now)).toBe(peer.expected)
      const damaged = local.invitation.replace('linkingSecret', 'missing')
      expect(readSelfHostedInvitation(damaged, peer, meta.now)).toBe(peer.expected)
    }
  )

  it('detects the restored generation with a new change below the old cursor', () => {
    const restored = peers.find((peer) => peer.expected === 'restored')
    const observed = SelfHostedIdentitySchema.parse(restored?.server)
    expect(compareSelfHostedIdentity(binding.server, observed)).toBe('restored')
    const changes = RecordChangesResponseSchema.parse(restore.changes)
    expect(changes.nextCursor).toBeGreaterThan(restore.snapshotCursor)
    expect(changes.nextCursor).toBeLessThan(binding.cursor)
    expect(changes.items[0]?.serverCursor).toBe(changes.nextCursor)
  })
})

describe('operator sign-in and encrypted transfer', () => {
  it('requires one device key and nonce for the operator exchange, not a Cloud code', () => {
    expect(SelfHostedLoginRequestSchema.safeParse(local.login).success).toBe(true)
    for (const invalid of [
      { credential: '123456' },
      { sessionNonce: undefined },
      { devicePublicKey: 'AQ==' }
    ]) {
      expect(SelfHostedLoginRequestSchema.safeParse({ ...local.login, ...invalid }).success).toBe(
        false
      )
    }
    expect(SelfHostedEnrollmentErrorSchema.parse(local.expired).error.code).toBe(
      'AUTH_CREDENTIAL_EXPIRED'
    )
  })

  it('requires explicit key state without inferring sync access from a plan or a setup token', () => {
    expect(SelfHostedLoginResponseSchema.parse(local.claimed).encryptionKeyState).toBe(
      'unconfigured'
    )
    expect(SelfHostedLoginResponseSchema.parse(local.returning).encryptionKeyState).toBe(
      'configured'
    )
    expect(SelfHostedLoginResponseSchema.safeParse(cloud.legacy).success).toBe(false)
    expect(VerifyOtpResponseSchema.parse(cloud.legacy).isPaid).toBeUndefined()
    expect(VerifyOtpResponseSchema.parse(cloud.paid).isPaid).toBe(true)
    expect(SelfHostedAccessResponseSchema.safeParse(cloud.paid).success).toBe(false)
    expect(SelfHostedAccessResponseSchema.safeParse(local.returning).success).toBe(false)
    expect(SelfHostedAccessResponseSchema.parse(local.access).access).toBe('self-hosted')
  })

  it('rejects public, Cloud, foreign and expired invitations before accepting any link material', () => {
    for (const payload of [
      local.connection,
      cloud.invitation,
      local.invitation.replace('/1 ', '/2 ')
    ]) {
      expect(readSelfHostedInvitation(payload, binding, meta.now)).toBe('wrong-format')
    }
    const wrongOwner = { ...binding, userId: 'another-owner' }
    expect(readSelfHostedInvitation(local.invitation, wrongOwner, meta.now)).toBe('wrong-owner')
    expect(readSelfHostedInvitation(local.invitation, binding, local.expiresAt)).toEqual(
      JSON.parse(cloud.invitation)
    )
    expect(readSelfHostedInvitation(local.invitation, binding, local.expiresAt + 1)).toBe('expired')
    const damaged = local.invitation.replace('linkingSecret', 'missing')
    expect(readSelfHostedInvitation(damaged, binding, meta.now)).toBe('malformed')
    expect(readSelfHostedInvitation(damaged, binding, local.expiresAt + 1)).toBe('expired')
    expect(readSelfHostedInvitation(damaged, wrongOwner, meta.now)).toBe('wrong-owner')
  })

  it.each([
    ['variant', '33333333-3333-4333-1333-333333333333'],
    ['version', '33333333-3333-a333-8333-333333333333']
  ])('refuses an invalid session UUID %s before releasing link material', (_, sessionId) => {
    const invitation = local.invitation.replace(
      /"sessionId":\s*"[^"]+"/,
      `"sessionId":"${sessionId}"`
    )
    expect(readSelfHostedInvitation(invitation, binding, meta.now)).toBe('malformed')
  })

  it('accepts the original filename only on the Cloud upload path', () => {
    expect(UploadInitRequestSchema.parse(cloud.upload).filename).toBe('example.pdf')
    expect(SelfHostedUploadInitRequestSchema.safeParse(cloud.upload).success).toBe(false)
    expect(SelfHostedUploadInitRequestSchema.parse(local.upload).filename).toBe('attachment')
  })

  it('keeps the existing write floor visible to an older app on a successful status read', () => {
    const status = SyncStatusSchema.parse(olderApp.status)
    expect(status.clientPolicy?.minWriteVersion).toBe(olderApp.write.error.minVersion)
    expect(status.pendingItems).toBe(1)
  })
})
