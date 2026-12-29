import { createServer } from 'node:http'
import { isIP, SocketAddress } from 'node:net'
import { finished } from 'node:stream/promises'
import { getRequestListener } from '@hono/node-server'

export function address(ip: string) {
  const version = isIP(ip)
  if (!version || ip.includes('%')) throw new Error('Invalid IP address')
  if (version === 4) return ip
  const canonical = new SocketAddress({ address: ip, family: 'ipv6' }).address
  return canonical.replace(/^::ffff:/, '')
}

export function httpServer(
  handle: (request: Request) => Response | Promise<Response>,
  proxy?: string
) {
  const listener = getRequestListener(
    (request, { incoming }) => {
      const peer = address(incoming.socket.remoteAddress ?? '')
      const forwarded = request.headers.get('x-forwarded-for')
      // Only the last address appended by the configured single hop is authoritative.
      const client =
        proxy === peer && forwarded ? address(forwarded.split(',').at(-1)?.trim() ?? '') : peer
      request.headers.delete('x-forwarded-for')
      request.headers.set('cf-connecting-ip', client)
      return handle(request)
    },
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
  return Object.assign(server, {
    async shutdown() {
      const closed = server[Symbol.asyncDispose]()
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
