import { randomUUID } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import type { DatabaseSync } from 'node:sqlite'
import type { Context } from 'hono'
import { decodeJwt, errors, jwtVerify } from 'jose'
import type { SelfHostedIdentity } from '@memry/contracts/self-hosted'
import { AppError, ErrorCodes } from '../../lib/errors'
import { getPublicKey } from '../../lib/jwt-keys'
import { checkTokenScope } from '../../lib/jwt-verify'
import { rotateRefreshToken } from '../../services/auth'
import type { AppContext } from '../../types'
import { ownerAccess } from '../access'
import { PrivateLinks } from '../linking'
import { transaction } from '../sqlite/statements'

export type SessionEvents = { revoked: [userId: string, deviceId: string] }
type End = { kind: 'logout' | 'all' } | { kind: 'revoke'; deviceId: string }
type Registration = { userId: string; deviceId: string; registrationId: string | undefined }

function invalid(): never {
  throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Sign in again', 401)
}

export class PrivateSessions {
  readonly links = new PrivateLinks(this)

  constructor(
    readonly db: DatabaseSync,
    readonly identity: SelfHostedIdentity,
    private readonly events: EventEmitter<SessionEvents>
  ) {
    transaction(db, () => {
      const { instanceId, generation } = identity
      db.prepare(
        'INSERT OR IGNORE INTO private_authority (id, instance_id, generation) VALUES (1, ?, ?)'
      ).run(instanceId, generation)
      const row = db.prepare('SELECT instance_id, generation FROM private_authority').get()
      if (row?.instance_id !== instanceId) throw new Error('Database belongs to another instance')
      if (row.generation !== generation) {
        this.retireAll()
        db.prepare('UPDATE private_authority SET generation = ?').run(generation)
      }
    })
  }

  epoch(publicKey: string) {
    const value = this.db
      .prepare(`SELECT COALESCE(
      (SELECT setup_epoch FROM devices WHERE auth_public_key = ?), setup_epoch
    ) AS epoch FROM private_authority`)
      .get(publicKey)?.epoch
    if (value === null) return undefined
    if (typeof value !== 'string') return invalid()
    return value
  }

  // setupAuthMiddleware has verified the bearer. v38 grants have no epoch until
  // the first registration change for their signing key or an owner-wide logout.
  setup(c: Context<AppContext>) {
    const key = c.get('setupDeviceKey')
    const jti = c.get('tokenJti')
    if (!key || !jti) return invalid()
    const token = decodeJwt(c.req.header('Authorization')!.slice(7))
    if (
      token.setup_epoch !== this.epoch(key) ||
      !token.exp ||
      token.exp <= Date.now() / 1000 ||
      this.db.prepare('SELECT 1 FROM consumed_setup_tokens WHERE jti = ?').get(jti)
    )
      return invalid()
    return { key, jti }
  }

  current({ userId, deviceId, registrationId }: Registration) {
    const row = this.db
      .prepare('SELECT registration_id, revoked_at FROM devices WHERE user_id = ? AND id = ?')
      .get(userId, deviceId)
    if (!row) invalid()
    if (row.revoked_at !== null)
      throw new AppError(ErrorCodes.AUTH_DEVICE_REVOKED, 'Device has been revoked', 403)
    if (row.registration_id !== (registrationId ?? null)) invalid()
  }

  async refresh(c: Context<AppContext>, refreshToken: string) {
    const key = await getPublicKey(c.env.JWT_PUBLIC_KEY)
    let claims
    let expired = false
    try {
      claims = (
        await jwtVerify(refreshToken, key, {
          algorithms: ['EdDSA'],
          issuer: 'memry-sync',
          audience: 'memry-client'
        })
      ).payload
    } catch (error) {
      if (!(error instanceof errors.JWTExpired)) return invalid()
      claims = error.payload
      expired = true
    }
    checkTokenScope(claims, this.identity)
    const { sub: userId, device_id: deviceId, registration_id: registrationId } = claims
    if (
      claims.type !== 'refresh' ||
      !userId ||
      typeof deviceId !== 'string' ||
      typeof registrationId !== 'string'
    )
      return invalid()
    await ownerAccess(c.env.DB, userId)
    const registration = { userId, deviceId, registrationId }
    this.current(registration)
    if (expired) throw new AppError(ErrorCodes.AUTH_TOKEN_EXPIRED, 'Refresh token expired', 401)
    const tokens = await rotateRefreshToken(
      c.env.DB,
      refreshToken,
      userId,
      deviceId,
      c.env.JWT_PRIVATE_KEY,
      {
        identity: this.identity,
        registrationId,
        onReuse: () => this.endRegistration(registration, { kind: 'logout' })
      }
    )
    return { ...tokens, expiresIn: 900 }
  }

  private retireAll() {
    const now = Math.floor(Date.now() / 1000)
    this.db.prepare('UPDATE private_authority SET setup_epoch = ?').run(randomUUID())
    this.db
      .prepare('UPDATE devices SET revoked_at = COALESCE(revoked_at, ?), setup_epoch = NULL')
      .run(now)
    this.db.exec(
      'UPDATE refresh_tokens SET revoked = 1 WHERE revoked = 0; UPDATE operator_credentials SET consumed = 1 WHERE consumed = 0'
    )
  }

  end(c: Context<AppContext>, action: End) {
    this.endRegistration(
      {
        userId: c.get('userId')!,
        deviceId: c.get('deviceId')!,
        registrationId: c.get('registrationId')
      },
      action
    )
  }

  private endRegistration(caller: Registration, action: End) {
    const { userId } = caller
    const devices = transaction(this.db, () => {
      this.current(caller)
      if (action.kind === 'all') {
        const active = this.db.prepare('SELECT id FROM devices WHERE revoked_at IS NULL').all()
        this.retireAll()
        return active.map((row) => String(row.id))
      }
      const target = action.kind === 'revoke' ? action.deviceId : caller.deviceId
      const revoked = action.kind === 'revoke' ? Math.floor(Date.now() / 1000) : null
      const changed = this.db
        .prepare(`UPDATE devices SET revoked_at = ?, registration_id = ?, setup_epoch = ?
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL`)
        .run(revoked, randomUUID(), randomUUID(), target, userId)
      if (!changed.changes)
        throw new AppError(ErrorCodes.AUTH_DEVICE_REVOKED, 'Device already revoked', 409)
      this.db
        .prepare('UPDATE refresh_tokens SET revoked = 1 WHERE device_id = ? AND revoked = 0')
        .run(target)
      return [target]
    })
    if (action.kind === 'all') this.links.cancel()
    for (const deviceId of devices) this.retired(userId, deviceId)
  }

  retired(userId: string, deviceId: string) {
    this.links.revoke(deviceId)
    this.events.emit('revoked', userId, deviceId)
  }
}
