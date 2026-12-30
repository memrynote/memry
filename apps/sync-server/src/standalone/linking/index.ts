import type { Context } from 'hono'
import { z } from 'zod'
import type { ApproveLinkingRequest, ScanLinkingRequest } from '@memry/contracts/linking-api'
import { AppError, ErrorCodes } from '../../lib/errors'
import { newInvitation, verifyScan } from '../../services/linking'
import type { AppContext } from '../../types'
import type { PrivateSessions } from '../owner/sessions'

type Scan = ScanLinkingRequest & { deviceName: string; devicePlatform: string }
type Scanner = {
  key: string
  jti: string
  epoch?: string
  newDevicePublicKey: string
  newDeviceConfirm: string
  newDeviceName: string
  newDevicePlatform: string
}
type Invite = {
  id: string
  userId: string
  deviceId: string
  registrationId: string | undefined
  expiresAt: number
}
type Link = Invite &
  (
    | { status: 'pending'; ephemeral_public_key: string; linking_secret_hash: string }
    | { status: 'scanned'; scanner: Scanner }
    | { status: 'approved'; scanner: Scanner; transfer: z.infer<typeof transfer> }
    | { status: 'completed' | 'expired' }
  )

const key = z
  .base64()
  .length(44)
  .regex(/[AEIMQUYcgkosw048]=$/)
const nonce = z.base64().length(32)
const masterKey = z.strictObject({
  encryptedMasterKey: z.base64().length(64),
  encryptedKeyNonce: nonce,
  keyConfirm: key
})
// The shared route already strips unknown extensions. Neither a provider block
// nor a partial vault block may pass as a private master-key-only transfer.
const transfer = z.union([
  masterKey,
  masterKey.extend({
    encryptedVaultTransfer: z.base64().min(24),
    encryptedVaultTransferNonce: nonce,
    vaultTransferConfirm: key,
    vaultTransferVersion: z.literal(1)
  })
])

function unavailable(): never {
  throw new AppError(ErrorCodes.LINKING_SESSION_NOT_FOUND, 'Linking session unavailable', 404)
}
function conflict(): never {
  throw new AppError(ErrorCodes.LINKING_INVALID_TRANSITION, 'Linking session has changed', 409)
}

// A single owner has one outstanding invitation. Only the active phase holds
// its proofs or ciphertext. No link survives replacement or a process restart.
export class PrivateLinks {
  private link?: Link
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly sessions: PrivateSessions) {}

  cancel() {
    clearTimeout(this.timer)
    this.link = undefined
  }

  revoke(deviceId: string) {
    const link = this.link
    if (
      link &&
      (link.deviceId === deviceId ||
        ('scanner' in link && this.sessions.epoch(link.scanner.key) !== link.scanner.epoch))
    )
      this.cancel()
  }

  renew(jti: string, next: string) {
    if (this.link && 'scanner' in this.link && this.link.scanner.jti === jti)
      this.link.scanner.jti = next
  }

  registered(jti: string) {
    if (this.link && 'scanner' in this.link && this.link.scanner.jti === jti) this.cancel()
  }

  private active(id: string) {
    const link = this.link
    if (!link || link.id !== id) return unavailable()
    if (link.status === 'expired' || link.expiresAt < Math.floor(Date.now() / 1000)) {
      this.cancel()
      throw new AppError(ErrorCodes.LINKING_SESSION_EXPIRED, 'Linking session expired', 410)
    }
    this.sessions.current(link)
    if ('scanner' in link && this.sessions.epoch(link.scanner.key) !== link.scanner.epoch) {
      this.cancel()
      return unavailable()
    }
    return link
  }

  private initiator(c: Context<AppContext>, id: string) {
    const link = this.active(id)
    if (
      link.userId !== c.get('userId') ||
      link.deviceId !== c.get('deviceId') ||
      link.registrationId !== c.get('registrationId')
    )
      return unavailable()
    return link
  }

  async initiate(c: Context<AppContext>, publicKey: string) {
    if (!key.safeParse(publicKey).success)
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid invitation key', 400)
    const { sessionId, expiresAt, linkingSecret, secretHash } = await newInvitation()
    const invite = {
      id: sessionId,
      userId: c.get('userId')!,
      deviceId: c.get('deviceId')!,
      registrationId: c.get('registrationId'),
      expiresAt
    }
    this.sessions.current(invite)
    this.cancel()
    this.link = {
      ...invite,
      status: 'pending',
      ephemeral_public_key: publicKey,
      linking_secret_hash: secretHash
    }
    this.timer = setTimeout(
      () => {
        this.link = { ...invite, status: 'expired' }
      },
      (expiresAt + 1) * 1000 - Date.now()
    )
    this.timer.unref()
    return { sessionId, expiresAt, linkingSecret }
  }

  async scan(c: Context<AppContext>, body: Scan) {
    const {
      sessionId,
      newDevicePublicKey,
      newDeviceConfirm,
      linkingSecret,
      scanConfirm,
      scanProof
    } = body
    this.sessions.setup(c)
    const link = this.active(sessionId)
    if (link.status !== 'pending') return conflict()
    if (link.userId !== c.get('userId')) return unavailable()
    try {
      if (!key.safeParse(newDevicePublicKey).success || !key.safeParse(newDeviceConfirm).success)
        throw new AppError(ErrorCodes.LINKING_SECRET_INVALID, 'Invalid scan proof', 403)
      await verifyScan(
        link,
        newDevicePublicKey,
        linkingSecret,
        scanConfirm,
        scanProof,
        c.get('compareSecrets')!
      )
    } catch (error) {
      if (this.link === link) this.cancel()
      throw error
    }
    const { key: deviceKey, jti } = this.sessions.setup(c)
    if (this.active(sessionId) !== link) return conflict()
    const { id, userId, deviceId, registrationId, expiresAt } = link
    this.link = {
      id,
      userId,
      deviceId,
      registrationId,
      expiresAt,
      status: 'scanned',
      scanner: {
        key: deviceKey,
        jti,
        epoch: this.sessions.epoch(deviceKey),
        newDevicePublicKey,
        newDeviceConfirm,
        newDeviceName: body.deviceName,
        newDevicePlatform: body.devicePlatform
      }
    }
    return { userId, initiatorDeviceId: deviceId }
  }

  poll(c: Context<AppContext>, sessionId: string) {
    const link = this.initiator(c, sessionId)
    const scanner = 'scanner' in link ? link.scanner : undefined
    return {
      sessionId,
      status: link.status,
      expiresAt: link.expiresAt,
      newDevicePublicKey: scanner?.newDevicePublicKey ?? null,
      newDeviceConfirm: scanner?.newDeviceConfirm ?? null,
      newDeviceName: scanner?.newDeviceName ?? null,
      newDevicePlatform: scanner?.newDevicePlatform ?? null
    }
  }

  approve(c: Context<AppContext>, body: ApproveLinkingRequest) {
    const { sessionId, ...sealed } = body
    const link = this.initiator(c, sessionId)
    if (link.status !== 'scanned') conflict()
    const parsed = transfer.safeParse(sealed)
    if (!parsed.success)
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid private transfer', 400)
    this.link = { ...link, status: 'approved', transfer: parsed.data }
  }

  complete(c: Context<AppContext>, sessionId: string) {
    const { key: deviceKey, jti } = this.sessions.setup(c)
    const link = this.active(sessionId)
    if (link.status === 'completed')
      throw new AppError(ErrorCodes.LINKING_CONCURRENT_ATTEMPT, 'Transfer already collected', 409)
    if (link.status !== 'approved') return conflict()
    if (
      link.userId !== c.get('userId') ||
      link.scanner.jti !== jti ||
      link.scanner.key !== deviceKey
    )
      throw new AppError(ErrorCodes.LINKING_ACCOUNT_MISMATCH, 'Not the scanning device', 403)
    const { id, userId, deviceId, registrationId, expiresAt } = link
    this.link = { id, userId, deviceId, registrationId, expiresAt, status: 'completed' }
    return link.transfer
  }
}
