import { createServer, ServerResponse } from 'node:http'
import { isIP, SocketAddress } from 'node:net'
import { finished } from 'node:stream/promises'
import { getRequestListener } from '@hono/node-server'
import type { PrivateSockets, SocketUpgrade } from './socket'

export function address(ip: string) {
  const version = isIP(ip)
  if (!version || ip.includes('%')) throw new Error('Invalid IP address')
  if (version === 4) return ip
  const canonical = new SocketAddress({ address: ip, family: 'ipv6' }).address
  return canonical.replace(/^::ffff:/, '')
}

export function httpServer(
  handle: (request: Request, upgrade?: SocketUpgrade) => Response | Promise<Response>,
  proxy?: string,
  sockets?: PrivateSockets
) {
  function dispatch(request: Request, remoteAddress?: string, upgrade?: SocketUpgrade) {
    const peer = address(remoteAddress ?? '')
    const forwarded = request.headers.get('x-forwarded-for')
    // Only the last address appended by the configured single hop is authoritative.
    const client =
      proxy === peer && forwarded ? address(forwarded.split(',').at(-1)?.trim() ?? '') : peer
    request.headers.delete('x-forwarded-for')
    request.headers.set('cf-connecting-ip', client)
    return handle(request, upgrade)
  }
  const listener = getRequestListener(
    (request, { incoming }) => dispatch(request, incoming.socket.remoteAddress),
    { overrideGlobalObjects: false, errorHandler: () => new Response(null, { status: 400 }) }
  )

  const pending = new Set<Promise<unknown>>()
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
    if (!server.listening || pending.size >= 16) {
      res.writeHead(503, { Connection: 'close', 'Retry-After': '1' }).end()
      return
    }
    const handler = listener(req, res).catch(() => {
      console.error('HTTP handler failed')
      res.destroy()
    })
    const task = Promise.allSettled([handler, finished(res)]).finally(() => pending.delete(task))
    pending.add(task)
  })
  server.maxConnections = 128
  server.on('upgrade', (request, socket, head) => {
    socket.once('error', () => socket.destroy())
    const reject = (status: number, headers?: Headers, body?: string) => {
      const response = new ServerResponse(request)
      response.assignSocket(request.socket)
      response.shouldKeepAlive = false
      response.writeHead(status, headers && Object.fromEntries(headers))
      response.end(body, () => socket.destroy())
    }
    if (!server.listening || pending.size >= 16) return reject(503)
    const upgrade = async () => {
      const headers = new Headers()
      for (const [name, value] of Object.entries(request.headers)) {
        if (value) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
      }
      const req = new Request('http://localhost' + request.url, { method: request.method, headers })
      const response = await dispatch(req, request.socket.remoteAddress, { request, socket, head })
      // On success ws already wrote the 101. Forward ordinary Hono errors intact.
      if (response.status !== 204) reject(response.status, response.headers, await response.text())
    }
    const task = upgrade()
      .catch(() => reject(400))
      .finally(() => pending.delete(task))
    pending.add(task)
  })
  return Object.assign(server, {
    async shutdown() {
      const closed = server[Symbol.asyncDispose]()
      sockets?.shutdown()
      const timer = setTimeout(() => server.closeAllConnections(), 5000)
      try {
        await closed
        await Promise.all(pending)
      } finally {
        clearTimeout(timer)
      }
    }
  })
}
