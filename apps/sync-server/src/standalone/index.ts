import { timingSafeEqual } from 'node:crypto'
import { createAdaptorServer } from '@hono/node-server'
import { matchedRoutes } from 'hono/route'
import { z } from 'zod'

import {
  SelfHostedIdentitySchema,
  SelfHostedOriginSchema,
  type SelfHostedIdentity
} from '@memry/contracts/self-hosted'
import { getPublicKey } from '../lib/jwt-keys'
import { createRouter } from '../routes/router'
import type { AppContext, Bindings } from '../types'

type Runtime = Pick<Bindings, 'DB' | 'STORAGE' | 'JWT_PUBLIC_KEY'> & {
  identity: SelfHostedIdentity
  consumeRateLimit: NonNullable<AppContext['Variables']['consumeRateLimit']>
}

// Match Hono's registered method and pattern, never a raw URL prefix.
// Enrollment, attachment uploads and sockets stay closed until their hosts land.
const allowed = new Set([
  'GET /auth/instance',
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
  'GET /sync/crdt/snapshot/:noteId'
])

async function compareSecrets(left: string, right: string) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function createStandaloneServer(origin: string, runtime?: Runtime) {
  const configuredOrigin = SelfHostedOriginSchema.parse(origin)
  const identity = runtime && SelfHostedIdentitySchema.parse(runtime.identity)
  if (runtime) {
    if (identity?.origin !== configuredOrigin) {
      throw new Error('Configured origin does not match instance')
    }
    await Promise.all([
      getPublicKey(runtime.JWT_PUBLIC_KEY),
      runtime.DB.prepare('SELECT 1 FROM users LIMIT 1').first(),
      runtime.STORAGE.head('readiness')
    ])
  }

  const app = createRouter((router) => {
    router.get('/ready', (c) =>
      runtime ? c.json({ status: 'ready' }) : c.json({ status: 'unavailable' }, 503)
    )
    router.use('*', async (c, next) => {
      const route = matchedRoutes(c).find((match) => match.method !== 'ALL')
      if (route?.path === '/health') return next()
      if (!route || !allowed.has(route.method + ' ' + route.path)) return c.notFound()
      if (!runtime) {
        return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Server not ready' } }, 503)
      }
      c.set('compareSecrets', compareSecrets)
      c.set('consumeRateLimit', runtime.consumeRateLimit)
      return next()
    })
    router.get('/auth/instance', (c) => c.json(identity))
  })

  const env = runtime && {
    DB: runtime.DB,
    STORAGE: runtime.STORAGE,
    JWT_PUBLIC_KEY: runtime.JWT_PUBLIC_KEY,
    ENVIRONMENT: 'standalone',
    SYNC_SOCKET_ITEMS_MAX_BYTES: '0'
  }
  return createAdaptorServer({
    overrideGlobalObjects: false,
    fetch: (request) => app.fetch(request, env)
  })
}

if (import.meta.main) {
  const port = z
    .string()
    .regex(/^[1-9]\d{0,4}$/)
    .transform(Number)
    .pipe(z.number().max(65535))
    .parse(process.env.PORT ?? '8080')
  const server = await createStandaloneServer(process.env.MEMRY_SYNC_ORIGIN ?? '')
  server.listen(port, '127.0.0.1')
}
