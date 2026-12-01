import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { trustSystemCertificates } from './system-ca'

// A private root, standing in for an antivirus or corporate proxy CA that the
// user's OS trusts and Node's bundled list does not.
function issueCertificates(dir: string): { ca: string; key: string; leaf: string } {
  const openssl = (...args: string[]): void => {
    execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' })
  }
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=Test Root',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem'
  )
  openssl(
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=localhost',
    '-keyout',
    'leaf.key',
    '-out',
    'leaf.csr'
  )
  writeFileSync(join(dir, 'leaf.ext'), 'subjectAltName=IP:127.0.0.1,DNS:localhost\n')
  openssl(
    'x509',
    '-req',
    '-in',
    'leaf.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-days',
    '1',
    '-extfile',
    'leaf.ext',
    '-out',
    'leaf.pem'
  )
  const read = (name: string): string => readFileSync(join(dir, name), 'utf8')
  return { ca: read('ca.pem'), key: read('leaf.key'), leaf: read('leaf.pem') }
}

describe('trustSystemCertificates', () => {
  const originalDefaults = tls.getCACertificates('default')
  let dir: string
  let ca: string
  let server: Server
  let url: string

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'memry-system-ca-'))
    const certs = issueCertificates(dir)
    ca = certs.ca
    // The chain ends in the self-signed root, as a re-signing proxy sends it.
    server = createServer({ key: certs.key, cert: certs.leaf + certs.ca }, (_req, res) => {
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`
  })

  afterEach(() => {
    vi.restoreAllMocks()
    tls.setDefaultCACertificates(originalDefaults)
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('lets fetch reach an endpoint whose root only the OS trusts', async () => {
    await expect(fetch(url)).rejects.toMatchObject({
      cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' }
    })

    const getCACertificates = tls.getCACertificates
    vi.spyOn(tls, 'getCACertificates').mockImplementation((type) =>
      type === 'system' ? [ca] : getCACertificates(type)
    )
    trustSystemCertificates()

    const response = await fetch(url)
    expect(await response.text()).toBe('ok')
  })
})
