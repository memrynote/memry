import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempDisposable, readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import { promisify } from 'node:util'
import { DeviceRegisterRequestSchema } from '@memry/contracts/auth-api'
import { SelfHostedLoginRequestSchema } from '@memry/contracts/self-hosted'
import vectors from '@memry/contracts/test-vectors/self-hosted.json' with { type: 'json' }
import { decodeJwt } from 'jose'
import { expect, it } from 'vitest'

const run = promisify(execFile)

it('signs the frozen setup challenge with the device key sent to the operator under Node ESM', async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'memry-private-'))
  const cert = join(dir.path, 'cert.pem')
  const key = join(dir.path, 'key.pem')
  await run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    key,
    '-out',
    cert
  ])
  await using listener = createServer({ cert: await readFile(cert), key: await readFile(key) })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Missing HTTPS listener')
  const origin = `https://127.0.0.1:${address.port}`
  const { server, claimed } = vectors.private
  const posts = new Map<string, Promise<unknown>>()
  let authorization: string | undefined
  listener.on('request', (req, res) => {
    if (req.method === 'GET' && req.url === '/auth/instance') {
      return res.end(JSON.stringify({ ...server, origin }))
    }
    if (req.method !== 'POST' || !req.url) return res.writeHead(404).end()
    posts.set(req.url, json(req))
    if (req.url === '/auth/operator') return res.end(JSON.stringify(claimed))
    authorization = req.headers.authorization
    return res.writeHead(501).end()
  })

  // Use Node's ESM loader, not Vitest's import transform. Only the child trusts this certificate.
  await run(process.execPath, ['--import', 'tsx', 'tests/private-protocol-client.ts', origin], {
    env: { NODE_EXTRA_CA_CERTS: cert },
    timeout: 15_000
  })

  const login = SelfHostedLoginRequestSchema.parse(await posts.get('/auth/operator'))
  const registration = DeviceRegisterRequestSchema.parse(await posts.get('/auth/devices'))
  expect(login.credential === vectors.private.login.credential).toBe(true)
  expect(authorization === `Bearer ${claimed.setupToken}`).toBe(true)
  expect(registration.sessionNonce).toBe(login.sessionNonce)
  expect(registration.authPublicKey === login.devicePublicKey).toBe(true)
  const publicKey = await crypto.subtle.importKey(
    'raw',
    Buffer.from(login.devicePublicKey, 'base64'),
    'Ed25519',
    false,
    ['verify']
  )
  const challenge = `${registration.challengeNonce}:${decodeJwt(claimed.setupToken).jti}`
  expect(
    await crypto.subtle.verify(
      'Ed25519',
      publicKey,
      Buffer.from(registration.challengeSignature, 'base64'),
      Buffer.from(challenge)
    )
  ).toBe(true)
})
