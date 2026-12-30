import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { promisify } from 'node:util'
import { host, listen } from './standalone-host'

export async function privateProxy(root: string, resources: AsyncDisposableStack) {
  let port = 0
  let drop = false
  const key = join(root, 'key.pem')
  const certPath = join(root, 'cert.pem')
  await promisify(execFile)(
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
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      certPath
    ],
    { timeout: 10_000 }
  )
  const cert = await readFile(certPath)
  const proxy = resources.use(createServer({ cert, key: await readFile(key) }))
  const origin = `https://${host}:${await listen(proxy)}`
  proxy.on('request', (req, res) => {
    const upstream = request(
      { host, port, path: req.url, method: req.method, headers: req.headers },
      (response) => {
        if (drop && req.url === '/auth/operator' && response.statusCode === 200) {
          drop = false
          response.resume()
          res.destroy()
          return
        }
        res.writeHead(response.statusCode ?? 502, response.headers)
        response.pipe(res)
      }
    )
    upstream.on('error', () => res.destroy())
    req.pipe(upstream)
  })
  const previous = getCACertificates()
  resources.defer(() => setDefaultCACertificates(previous))
  setDefaultCACertificates([cert])
  return {
    origin,
    loseNextExchange() {
      drop = true
    },
    forwardTo(next: number) {
      port = next
    }
  }
}
