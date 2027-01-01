import { timingSafeEqual } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { resolve } from 'node:path'
import { matchedRoutes } from 'hono/route'
import { z } from 'zod'

import {
  SelfHostedAccessResponseSchema,
  SelfHostedIdentitySchema,
  SelfHostedOriginSchema,
  type SelfHostedIdentity
} from '@memry/contracts/self-hosted'
import { getPublicKey } from '../lib/jwt-keys'
import { redactStandaloneLogs } from '../lib/logger'
import { authMiddleware } from '../middleware/auth'
import { createRateLimiter } from '../middleware/rate-limit'
import { createRouter } from '../routes/router'
import type { AppContext, Bindings } from '../types'
import { ownerAccess, standaloneDatabase } from './access'
import { runBackup } from './backup'
import { connectionPage, pagePolicy } from './connection-page'
import { address, httpServer } from './http'
import { localRateLimits } from './limits'
import { Maintenance } from './maintenance'
import { removeOwner } from './maintenance/remove-owner'
import { ownerRoutes } from './owner/routes'
import { PrivateSessions, type SessionEvents } from './owner/sessions'
import { listenForLogin, login } from './owner/terminal'
import { PrivateSockets } from './socket'
import { openVolume } from './volume'

type Runtime = Pick<Bindings, 'DB' | 'STORAGE' | 'JWT_PUBLIC_KEY'> & {
  sqlite?: Awaited<ReturnType<typeof openVolume>>['sqlite']
  JWT_PRIVATE_KEY?: string
  trustedProxy?: string
  identity: SelfHostedIdentity
  consumeRateLimit: NonNullable<AppContext['Variables']['consumeRateLimit']>
}

// Match Hono's registered method and pattern, never a raw URL prefix.
const allowed = new Set([
  'GET /',
  'GET /auth/instance',
  'GET /auth/access',
  'POST /auth/operator',
  'POST /auth/setup-token/renew',
  'POST /auth/devices',
  'GET /auth/devices',
  'POST /auth/refresh',
  'POST /auth/logout',
  'POST /auth/logout-all',
  'POST /auth/setup',
  'GET /auth/key-verifier',
  'GET /auth/recovery-info',
  'POST /auth/linking/initiate',
  'POST /auth/linking/scan',
  'GET /auth/linking/session/:sessionId',
  'POST /auth/linking/approve',
  'POST /auth/linking/complete',
  'GET /devices',
  'DELETE /devices/:id',
  'PATCH /devices/:id',
  'GET /sync/vaults',
  'POST /sync/vaults',
  'DELETE /sync/vaults/:vaultId',
  'PUT /sync/vaults/:vaultId/icon',
  'GET /sync/storage',
  'GET /sync/status',
  'GET /sync/records/status',
  'GET /sync/manifest',
  'GET /sync/changes',
  'POST /sync/push',
  'POST /sync/pull',
  'GET /sync/items/:id',
  'GET /sync/records/manifest',
  'GET /sync/records/changes',
  'POST /sync/records/push',
  'POST /sync/records/pull',
  'GET /sync/records/items/:id',
  'POST /sync/crdt/updates',
  'POST /sync/crdt/updates/push-batch',
  'GET /sync/crdt/updates',
  'POST /sync/crdt/updates/batch',
  'GET /sync/crdt/manifest',
  'POST /sync/crdt/snapshot',
  'POST /sync/crdt/snapshot/batch',
  'POST /sync/crdt/snapshots/batch',
  'GET /sync/crdt/snapshot/:noteId',
  'POST /sync/attachments/upload/initiate',
  'PUT /sync/attachments/upload/:session_id/chunk/:chunk_index',
  'POST /sync/attachments/upload/:session_id/complete',
  'GET /sync/attachments/upload/:session_id',
  'DELETE /sync/attachments/upload/:session_id',
  'POST /sync/attachments/dereference',
  'POST /sync/attachments/holds',
  'POST /sync/attachments/holds/release',
  'POST /sync/attachments/presign-batch',
  'HEAD /sync/attachments/chunks/:chunk_hash',
  'GET /sync/attachments/chunks/:chunk_hash',
  'GET /sync/attachments/:attachment_id/manifest',
  'POST /sync/attachments/manifests/batch',
  'PUT /sync/attachments/:attachment_id/manifest'
])

async function compareSecrets(left: string, right: string) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function createStandaloneServer(origin: string, runtime?: Runtime) {
  const configuredOrigin = SelfHostedOriginSchema.parse(origin)
  const identity = runtime && SelfHostedIdentitySchema.parse(runtime.identity)
  const consumeRateLimit = runtime?.consumeRateLimit
  if (runtime) {
    if (typeof consumeRateLimit !== 'function') throw new Error('Missing standalone rate limiter')
    if (identity?.origin !== configuredOrigin) {
      throw new Error('Configured origin does not match instance')
    }
    await Promise.all([
      getPublicKey(runtime.JWT_PUBLIC_KEY),
      runtime.DB.prepare('SELECT 1 FROM users LIMIT 1').first(),
      runtime.STORAGE.head('readiness')
    ])
  }

  const sessionEvents = new EventEmitter<SessionEvents>()
  const privateSessions =
    runtime?.sqlite && runtime.JWT_PRIVATE_KEY && identity
      ? new PrivateSessions(runtime.sqlite, identity, sessionEvents)
      : undefined
  const privateSockets =
    privateSessions && runtime && new PrivateSockets(privateSessions, runtime.JWT_PUBLIC_KEY)
  sessionEvents.on('revoked', (userId, deviceId) => privateSockets?.revoke(userId, deviceId))
  const upgrades = createRateLimiter({ keyPrefix: 'upgrade', maxRequests: 15, windowSeconds: 60 })
  const discovery = createRateLimiter({ keyPrefix: 'instance', maxRequests: 60, windowSeconds: 60 })
  const env = runtime && {
    DB: standaloneDatabase(runtime.DB),
    STORAGE: runtime.STORAGE,
    JWT_PUBLIC_KEY: runtime.JWT_PUBLIC_KEY,
    JWT_PRIVATE_KEY: runtime.JWT_PRIVATE_KEY,
    privateIdentity: identity,
    privateSessions,
    privateSockets,
    ENVIRONMENT: 'standalone',
    SYNC_SOCKET_ITEMS_MAX_BYTES: privateSockets ? undefined : '0'
  }
  const maintenance = env && new Maintenance(env)
  const app = createRouter((router) => {
    router.use('*', async (c, next) => {
      c.set('consumeRateLimit', consumeRateLimit)
      if (runtime && c.req.header('upgrade')) return upgrades(c, next)
      return next()
    })
    router.use('*', async (c, next) => {
      const route = matchedRoutes(c).find((match) => match.method !== 'ALL')
      if (c.req.header('upgrade')) {
        if (
          c.env?.socketUpgrade &&
          privateSockets &&
          c.req.method === 'GET' &&
          route?.path === '/sync/ws'
        )
          return next()
        return c.notFound()
      }
      if (route?.path === '/health' || route?.path === '/ready') return next()
      if (!route || !allowed.has(route.method + ' ' + route.path)) return c.notFound()
      if (!runtime) {
        return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Server not ready' } }, 503)
      }
      c.set('compareSecrets', compareSecrets)
      return next()
    })
    if (maintenance) router.use('/sync/*', (c, next) => maintenance.request(c, next))
    router.get('/ready', (c) =>
      maintenance?.ready ? c.json({ status: 'ready' }) : c.json({ status: 'unavailable' }, 503)
    )
    router.use('/devices/*', authMiddleware, async (c, next) => {
      await ownerAccess(c.env.DB, c.get('userId')!)
      await next()
    })
    if (privateSessions) ownerRoutes(router, privateSessions)
    router.get('/', connectionPage(configuredOrigin))
    router.get('/auth/instance', discovery, (c) => c.json(identity))
    router.get('/auth/access', authMiddleware, async (c) => {
      const state = await ownerAccess(c.env.DB, c.get('userId')!)
      return c.json(SelfHostedAccessResponseSchema.parse(state))
    })
  })

  const server = httpServer(
    async (request, socketUpgrade) => {
      const response = await app.fetch(request, socketUpgrade ? { ...env, socketUpgrade } : env)
      // The shared API middleware denies all styles and images. Only the page uses them.
      if (response.headers.get('content-type')?.startsWith('text/html'))
        response.headers.set('Content-Security-Policy', pagePolicy)
      return response
    },
    runtime?.trustedProxy,
    privateSockets
  )
  server.once('close', () => privateSessions?.links.cancel())
  return Object.assign(server, { sessionEvents, maintenance })
}

const config = z.object({
  MEMRY_SYNC_ORIGIN: SelfHostedOriginSchema,
  MEMRY_SYNC_DATA_DIR: z.string().min(1),
  MEMRY_SYNC_LISTEN: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  MEMRY_SYNC_TRUSTED_PROXY: z.string().transform(address).optional(),
  PORT: z
    .string()
    .regex(/^[1-9]\d{0,4}$/)
    .default('8080')
    .transform(Number)
    .pipe(z.number().max(65535))
})

if (import.meta.main && ['backup', 'verify', 'restore', 'activate'].includes(process.argv[2])) {
  redactStandaloneLogs()
  try {
    await runBackup(
      {
        root: z.string().min(1).parse(process.env.MEMRY_SYNC_DATA_DIR),
        origin: SelfHostedOriginSchema.parse(process.env.MEMRY_SYNC_ORIGIN),
        migrations: resolve(import.meta.dirname, '../migrations')
      },
      process.argv.slice(2)
    )
  } catch {
    console.error(
      'Operation failed. Stop the writer. Check the command, private paths, origin, owner, backup integrity and free space. Retry a failed restore or activation on a new empty volume.'
    )
    process.exitCode = 1
  }
} else if (import.meta.main && process.argv.length === 3 && process.argv[2] === 'remove-owner') {
  try {
    await removeOwner(
      z.string().min(1).parse(process.env.MEMRY_SYNC_DATA_DIR),
      SelfHostedOriginSchema.parse(process.env.MEMRY_SYNC_ORIGIN),
      resolve(import.meta.dirname, '../migrations')
    )
  } catch {
    console.error(
      'Removal not complete. Check confirmation, stop the server and retry on the same private volume.'
    )
    process.exitCode = 1
  }
} else if (import.meta.main && process.argv.length > 2) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== 'login') throw new Error('Invalid command')
    process.chdir(z.string().min(1).parse(process.env.MEMRY_SYNC_DATA_DIR))
    await login()
  } catch {
    console.error(
      'Run memry-sync login in a terminal with the server running. Check owner state and storage.'
    )
    process.exitCode = 1
  }
} else if (import.meta.main) {
  redactStandaloneLogs()
  let stage = 'configuration'
  try {
    const {
      MEMRY_SYNC_ORIGIN: origin,
      MEMRY_SYNC_DATA_DIR: root,
      MEMRY_SYNC_LISTEN: listen,
      MEMRY_SYNC_TRUSTED_PROXY: trustedProxy,
      PORT: port
    } = config.parse(process.env)
    if (trustedProxy === '0.0.0.0' || trustedProxy === '::') throw new Error('Invalid proxy')
    stage = 'private volume, instance origin or migrations'
    await using resources = new AsyncDisposableStack()
    const volume = await openVolume(
      root,
      origin,
      resolve(import.meta.dirname, '../migrations'),
      resources
    )
    stage = 'startup checks'
    const server = await createStandaloneServer(origin, {
      ...volume,
      trustedProxy,
      consumeRateLimit: localRateLimits(volume.DB)
    })
    stage = 'maintenance recovery'
    await server.maintenance?.start(root, resources)
    stage = 'operator socket'
    process.chdir(root)
    resources.use(await listenForLogin(volume.sqlite, volume.identity))
    stage = 'listening port'
    server.listen(port, listen)
    await once(server, 'listening')
    stage = 'shutdown'
    console.info('Standalone sync ready')
    await new Promise<void>((stop) => {
      process.once('SIGTERM', stop)
      process.once('SIGINT', stop)
    })
    await server.shutdown()
  } catch {
    console.error('Standalone sync failed. Check ' + stage + '.')
    process.exitCode = 1
  }
}
