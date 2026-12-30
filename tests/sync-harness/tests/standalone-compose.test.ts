import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { UploadInitResponseSchema } from '@memry/contracts/blob-api'
import { SelfHostedConnectionLinkSchema } from '@memry/contracts/self-hosted'
import { SYNC_SOCKET_PING, SYNC_SOCKET_PONG } from '@memry/contracts/sync-socket'
import sodium from 'libsodium-wrappers-sumo'
import { expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { encodeSignaturePayload } from '../../../apps/sync-server/src/lib/cbor'
import { PrivateProtocolDriver, readPrivateIdentity } from '../src/private-protocol'
import { createRecoveryKey, recoverVaultKey } from '../src/private-recovery'
import { SimulatedDevice } from '../src/simulated-device'

const kit = resolve(import.meta.dirname, '../../../self-hosted')

async function port() {
  await using server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port')
  return address.port
}

async function proxy(resources: AsyncDisposableStack, cwd: string, upstream: number, tls: number) {
  const origin = 'https://127.0.0.1:' + tls
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      'key.pem',
      '-out',
      'fullchain.pem'
    ],
    { cwd, stdio: 'ignore', timeout: 10_000 }
  )
  const config = readFileSync(join(kit, 'nginx.conf'), 'utf8')
    .replace('127.0.0.1:443', '127.0.0.1:' + tls)
    .replace('127.0.0.1:8080', '127.0.0.1:' + upstream)
    .replaceAll('/etc/nginx/memry/', cwd + '/')
    .replace('sync.example.test', '127.0.0.1')
  writeFileSync(join(cwd, 'nginx.conf'), `daemon off; pid nginx.pid; events {} http { ${config} }`)
  const child = spawn('nginx', ['-p', cwd, '-c', 'nginx.conf', '-e', 'stderr'], { cwd })
  await once(child, 'spawn')
  const stopped = once(child, 'close')
  resources.defer(async () => {
    child.kill()
    await stopped
  })
  const previous = getCACertificates()
  resources.defer(() => setDefaultCACertificates(previous))
  setDefaultCACertificates([...previous, readFileSync(join(cwd, 'fullchain.pem'))])
  await vi.waitFor(
    async () => {
      expect((await fetch(origin + '/health')).status).toBe(200)
    },
    { timeout: 5000 }
  )
  const check = spawnSync('sh', [join(kit, 'check-https.sh'), origin], {
    env: { ...process.env, NO_PROXY: '127.0.0.1' },
    encoding: 'utf8',
    timeout: 15_000
  })
  expect(check.status).toBe(1)
  expect(check.stderr).toContain('certificate chain')
  execFileSync('sh', [join(kit, 'check-https.sh'), origin], {
    env: { ...process.env, NO_PROXY: '127.0.0.1', CURL_CA_BUNDLE: join(cwd, 'fullchain.pem') },
    timeout: 15_000
  })
}

async function page(origin: string) {
  const response = await fetch(origin, { redirect: 'error' })
  expect(response.status).toBe(200)
  const html = await response.text()
  const href = html.match(/href="([^"]+)"/)?.[1]
  expect(SelfHostedConnectionLinkSchema.parse(href)).toBe(origin)
  const png = html.match(/data:image\/png;base64,([^"]+)/)?.[1]
  if (!png) throw new Error('Missing local QR')
  const decoded = execFileSync(
    'python3',
    [
      '-c',
      `
import sys, io, zxingcpp
from PIL import Image
[code] = zxingcpp.read_barcodes(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB'))
sys.stdout.write(code.text)`
    ],
    { input: Buffer.from(png, 'base64'), encoding: 'utf8', timeout: 5000 }
  )
  expect(decoded === href).toBe(true)
  expect(/MEMRY-PRIVATE-LINK|linkingSecret|[a-f0-9]{64}/.test(html)).toBe(false)
  return html
}

async function attachment(
  origin: string,
  headers: Record<string, string>,
  signingKey: Uint8Array,
  deviceId: string
) {
  const bytes = randomBytes(4 * 1024 * 1024)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const base = origin + '/sync/attachments/'
  const post = (path: string, body: unknown) =>
    fetch(base + path, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify(body)
    })
  const init = await post('upload/initiate', {
    attachmentId: crypto.randomUUID(),
    filename: 'attachment',
    totalSize: bytes.length - 40,
    encryptedSize: bytes.length,
    chunkCount: 1,
    chunkHashes: [hash]
  })
  expect(init.status).toBe(201)
  const session = 'upload/' + UploadInitResponseSchema.parse(await init.json()).sessionId
  const put = await fetch(base + session + '/chunk/0', {
    method: 'PUT',
    headers,
    body: bytes,
    redirect: 'error'
  })
  expect(put.status).toBe(200)
  const fields = {
    encryptedManifest: randomBytes(160).toString('base64'),
    manifestNonce: randomBytes(24).toString('base64'),
    encryptedFileKey: randomBytes(48).toString('base64'),
    keyNonce: randomBytes(24).toString('base64')
  }
  const signature = sodium.crypto_sign_detached(
    encodeSignaturePayload(fields, 'ATTACHMENT_MANIFEST'),
    signingKey
  )
  const complete = await post(session + '/complete', {
    ...fields,
    signerDeviceId: deviceId,
    manifestSignature: Buffer.from(signature).toString('base64')
  })
  expect(complete.status).toBe(200)
  return async () => {
    const chunk = await fetch(base + 'chunks/' + hash, { headers, redirect: 'error' })
    expect(chunk.status).toBe(200)
    expect(bytes.equals(Buffer.from(await chunk.arrayBuffer()))).toBe(true)
  }
}

// The image is built separately for each target. Never pull or start a stack in the Worker suite.
it.runIf(process.env.MEMRY_COMPOSE_IMAGE)(
  'claims and recreates a private Compose server behind the kit TLS proxy',
  async () => {
    await using resources = new AsyncDisposableStack()
    const cwd = mkdtempSync(join(tmpdir(), 'memry-compose-'))
    resources.defer(() => rmSync(cwd, { recursive: true, force: true }))
    copyFileSync(join(kit, 'compose.yaml'), join(cwd, 'compose.yaml'))
    const upstream = await port()
    const tls = await port()
    const origin = 'https://127.0.0.1:' + tls
    const env = {
      ...process.env,
      COMPOSE_PROJECT_NAME: 'sync-' + crypto.randomUUID(),
      COMPOSE_FILE: 'compose.yaml',
      MEMRY_SYNC_ORIGIN: origin,
      MEMRY_SYNC_PORT: String(upstream),
      MEMRY_SYNC_IMAGE: process.env.MEMRY_COMPOSE_IMAGE
    }
    const compose = (...args: string[]) =>
      execFileSync('docker', ['compose', ...args], {
        env,
        cwd,
        encoding: 'utf8',
        timeout: 60_000,
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    resources.defer(() => {
      compose('down', '--volumes')
    })
    const up = () => compose('up', '-d', '--wait', '--wait-timeout', '45', '--force-recreate')
    up()
    const original = compose('ps', '-q', 'sync')
    expect(original).not.toBe('')
    expect(compose('port', 'sync', '8080')).toBe('127.0.0.1:' + upstream)
    expect(Number(compose('exec', '-T', 'sync', 'id', '-u'))).toBeGreaterThan(0)
    await proxy(resources, cwd, upstream, tls)
    const identity = await readPrivateIdentity(origin)
    const before = await page(origin)
    const args =
      process.platform === 'darwin'
        ? ['-q', '/dev/null', 'docker', 'compose', 'exec', 'sync', 'memry-sync', 'login']
        : ['-qec', 'docker compose exec sync memry-sync login', '/dev/null']
    const login = spawnSync('script', args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const codes = login.stdout?.match(/[0-9a-f]{64}/g)
    if (login.status !== 0 || codes?.length !== 1 || !login.stdout.includes(identity.instanceId))
      throw new Error('Expected a one-use code for this instance on the operator terminal')
    const driver = new PrivateProtocolDriver(identity)
    const pending = await driver.exchangeOperatorCredential(codes[0])
    const session = await driver.registerDevice(pending)
    const { key, phrase } = createRecoveryKey()
    await driver.configureKey(session.accessToken, key)
    expect((await page(origin)) === before).toBe(true)
    const headers = {
      Authorization: 'Bearer ' + session.accessToken,
      'X-Memry-Vault-Id': 'default'
    }
    const socket = new WebSocket(origin.replace('https:', 'wss:') + '/sync/ws', {
      headers: { ...headers, 'X-App-Version': '1.0.0' },
      handshakeTimeout: 5000
    })
    resources.defer(() => socket.terminate())
    await once(socket, 'open')
    socket.send(SYNC_SOCKET_PING)
    const [pong] = await once(socket, 'message', { signal: AbortSignal.timeout(5000) })
    expect(String(pong)).toBe(SYNC_SOCKET_PONG)
    socket.close()
    await once(socket, 'close')
    const device = () =>
      new SimulatedDevice(
        {
          ...session,
          signingSecretKey: pending.signingSecretKey,
          signingPublicKey: Buffer.from(pending.devicePublicKey, 'base64'),
          userId: pending.grant.userId,
          authPublicKeyBase64: pending.devicePublicKey,
          vaultKey: recoverVaultKey(phrase, key)
        },
        (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input)
          return fetch(origin + url.pathname + url.search, { ...init, redirect: 'error' })
        }
      )
    const writer = device()
    const id = crypto.randomUUID()
    const note = await writer.createItem('note', id, { title: 'Private fixture' })
    expect((await writer.push()).accepted).toEqual([id])
    const verifyChunk = await attachment(
      origin,
      headers,
      pending.signingSecretKey,
      session.deviceId
    )
    const logs = compose('logs', 'sync')
    expect(logs.includes(codes[0]) || logs.includes(session.accessToken)).toBe(false)
    up()
    expect(compose('ps', '-q', 'sync')).not.toBe(original)
    expect(await readPrivateIdentity(origin)).toEqual(identity)
    expect((await device().pull()).items).toEqual([note])
    await verifyChunk()
  },
  120_000
)
