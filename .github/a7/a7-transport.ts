import { once } from 'node:events'
import { connect, createServer, type Socket } from 'node:net'

export async function openLink(target: string) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(target)) throw new Error('A7 target')
  const host = '127.0.0.1'
  const sockets = new Set<Socket>()
  let accepted = 0
  const server = createServer((client) => {
    const upstream = connect(Number(new URL(target).port), host)
    accepted++
    const drop = () => {
      client.destroy()
      upstream.destroy()
      sockets.delete(client)
      sockets.delete(upstream)
    }
    for (const socket of [client, upstream]) {
      sockets.add(socket)
      socket.on('error', drop).on('close', drop)
    }
    client.pipe(upstream).pipe(client)
  })
  async function listen(port: number) {
    server.listen(port, host)
    await once(server, 'listening')
  }
  async function close() {
    if (!server.listening) return
    const closed = once(server, 'close')
    server.close()
    for (const socket of sockets) socket.destroy()
    await closed
  }
  await listen(0)
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('A7 bind')
  const port = address.port
  return {
    url: 'http://' + host + ':' + port,
    close,
    async cut() {
      if (!server.listening || accepted < 2) throw new Error('A7 no traffic')
      await close()
      const probe = connect(port, host)
      try {
        await once(probe, 'connect')
        throw new Error('A7 transport still open')
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED'))
          throw error
      } finally {
        probe.destroy()
      }
    },
    async restore() {
      if (server.listening) throw new Error('A7 missing cut')
      await listen(port)
    }
  }
}
