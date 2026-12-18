const fs = require('node:fs')
const http = require('node:http')
const crypto = require('node:crypto')
const [port, mode] = process.argv.slice(2)
const dir = process.env.HOME
const server = http.createServer((req, res) => {
  if (req.url === '/finish' && mode === 'original') {
    res.end('ok', () => process.exit(0))
    return
  }
  const id = process.env.CASE === 'repeat' ? '0'.repeat(32) : crypto.randomBytes(16).toString('hex')
  res.end(
    JSON.stringify([
      { type: 'page', id, webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/devtools/page/' + id }
    ])
  )
})
server.on('upgrade', (req, socket) => {
  const key = crypto
    .createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      key +
      '\r\n\r\n'
  )
  let buf = Buffer.alloc(0)
  socket.on('error', () => socket.destroy())
  socket.on('data', (bytes) => {
    buf = Buffer.concat([buf, bytes])
    while (buf.length >= 6) {
      if ((buf[0] & 15) === 8) return socket.end(Buffer.from([136, 0]))
      const extended = (buf[1] & 127) === 126
      const n = extended ? buf.readUInt16BE(2) : buf[1] & 127
      const offset = extended ? 8 : 6
      if (buf.length < offset + n) return
      const payload = buf.subarray(offset, offset + n)
      for (let i = 0; i < n; i++) payload[i] ^= buf[offset - 4 + (i % 4)]
      const { id, params } = JSON.parse(payload)
      const value = params.expression.includes('firstPaintMs')
        ? { fcpMs: 10, noteReadableMs: mode === 'missing' ? undefined : 15 }
        : true
      const reply = Buffer.from(JSON.stringify({ id, result: { result: { value } } }))
      socket.write(Buffer.concat([Buffer.from([129, reply.length]), reply]))
      buf = buf.subarray(offset + n)
    }
  })
})
process.on('SIGTERM', () => {
  if (mode === 'stuck') return
  fs.appendFileSync(dir + '/terms', port + '\n')
  setTimeout(() => process.exit(mode === 'child17' ? 17 : 0), 80)
})
if (mode !== 'original') process.on('disconnect', () => process.exit(93))
setTimeout(() => process.exit(94), mode === 'stuck' ? 35000 : 15000)
server.listen(+port, '127.0.0.1', () => {
  const now = new Date().toISOString().replace('T', ' ').slice(0, -1)
  fs.appendFileSync(
    dir + '/main.log',
    now +
      ' [info]  [ (Main) ] MemryNote 1 starting (packaged)\n' +
      now +
      ' [info]  [ (Main) ] main window shown (ready-to-show)\n' +
      now +
      " [info]  [ (Startup) ] launch timeline {\n  reason: 'ready-to-show',\n  rendererLoadedMs: 7\n}\n"
  )
  fs.writeFileSync(dir + '/ready', port)
})
