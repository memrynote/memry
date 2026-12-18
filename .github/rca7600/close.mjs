import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { get } from 'node:http'
import { connect } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

const proc = '/proc'
const read = (name) => readFileSync(proc + '/' + name, 'utf8')
function identity(pid) {
  const stat = read(pid + '/stat')
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  if (!/^\d+$/.test(fields[19])) throw Error()
  return fields[0] === 'Z' ? null : fields[19]
}

function listener(port) {
  const rows = ['tcp', 'tcp6']
    .flatMap((table) =>
      read('net/' + table)
        .trim()
        .split('\n')
        .slice(1)
    )
    .map((line) => line.trim().split(/\s+/))
    .filter((f) => f[3] === '0A' && parseInt(f[1].split(':')[1], 16) === port)
  if (!rows.length) return null
  if (rows.length !== 1 || !rows[0][1].startsWith('0100007F:') || !/^[1-9]\d*$/.test(rows[0][9]))
    throw Error()
  return rows[0][9]
}

// Only the live wrapper and its children, never a process-name or system PID scan.
function owner({ child, port, profile }) {
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !profile ||
    !Number.isInteger(child.pid) ||
    child.pid <= 1 ||
    child.exitCode !== null ||
    child.signalCode !== null
  )
    throw Error()
  const inode = listener(port)
  if (!inode) throw Error()
  const queue = new Set([child.pid])
  for (const pid of queue) {
    if (queue.size > 128) throw Error()
    const start = identity(pid)
    if (!start) continue
    const argv = read(pid + '/cmdline').split('\0')
    if (
      !argv.some((a) => a.startsWith('--type=')) &&
      argv.includes('--user-data-dir=' + profile) &&
      argv.includes('--remote-debugging-port=' + port)
    ) {
      for (const fd of readdirSync(proc + '/' + pid + '/fd')) {
        try {
          if (
            readlinkSync(proc + '/' + pid + '/fd/' + fd) === 'socket:[' + inode + ']' &&
            identity(pid) === start
          )
            return { pid, start, inode }
        } catch (e) {
          if (e.code !== 'ENOENT') throw e
        }
      }
    }
    for (const tid of readdirSync(proc + '/' + pid + '/task')) {
      for (const id of read(pid + '/task/' + tid + '/children').match(/\d+/g) ?? [])
        queue.add(Number(id))
    }
  }
  throw Error()
}

function version(port, signal) {
  return new Promise((resolve, reject) => {
    const req = get(
      { host: '127.0.0.1', port, path: '/json/version', agent: false, signal },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy()
          reject(Error())
          return
        }
        let body = ''
        res.on('data', (chunk) => {
          body += chunk
          if (body.length > 65536) res.destroy(Error())
        })
        res.on('error', reject)
        res.on('end', () => {
          try {
            const url = JSON.parse(body).webSocketDebuggerUrl
            const prefix = 'ws://127.0.0.1:' + port + '/devtools/browser/'
            if (
              typeof url !== 'string' ||
              !url.startsWith(prefix) ||
              url.length !== prefix.length + 36 ||
              !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(url.slice(prefix.length))
            )
              throw Error()
            resolve(url)
          } catch {
            reject(Error())
          }
        })
      }
    )
    req.on('error', reject)
  })
}

function sendClose(url, verify, signal, emit) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const ws = new WebSocket(url)
    let sent = false,
      done = false
    function finish(code, ok) {
      if (done) return
      done = true
      signal.removeEventListener('abort', abort)
      emit(code)
      ws.close()
      if (ok) resolve()
      else reject(Error())
    }
    const abort = () => finish('WS_TIMEOUT', false)
    signal.addEventListener('abort', abort, { once: true })
    ws.addEventListener(
      'open',
      () => {
        if (done) return
        try {
          verify()
          signal.throwIfAborted()
          ws.send('{"id":1,"method":"Browser.close"}')
          sent = true
          emit('SENT')
        } catch {
          finish('REJECT', false)
        }
      },
      { once: true }
    )
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data)
        if (msg.id !== 1 || !sent) return
        if (msg.error || !msg.result) finish('CDP_ERROR', false)
        else finish('ACK', true)
      } catch {
        finish('CDP_ERROR', false)
      }
    })
    ws.addEventListener('error', () => finish('DISCONNECT', sent), { once: true })
    ws.addEventListener('close', () => finish('DISCONNECT', sent), { once: true })
  })
}

function refused(port, signal) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port, signal })
    socket.once('connect', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', (e) => resolve(e.code === 'ECONNREFUSED'))
    socket.once('close', () => resolve(false))
  })
}

export async function closeOwned(app, emit, deadline = 20000) {
  const signal = AbortSignal.timeout(deadline)
  try {
    const first = owner(app)
    const verify = () => {
      const current = owner(app)
      if (
        first.pid !== current.pid ||
        first.start !== current.start ||
        first.inode !== current.inode
      )
        throw Error()
    }
    emit('OWNED')
    const url = await version(app.port, signal)
    verify()
    await sendClose(url, verify, signal, emit)
    let state
    while (!signal.aborted) {
      const inode = listener(app.port)
      if (inode && inode !== first.inode) throw Error()
      if (inode && state !== 'LISTENING') emit((state = 'LISTENING'))
      if (!inode && state !== 'REFUSED' && (await refused(app.port, signal)))
        emit((state = 'REFUSED'))
      let alive
      try {
        alive = identity(first.pid) === first.start
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
        alive = false
      }
      if (
        !alive &&
        !inode &&
        state === 'REFUSED' &&
        (app.child.exitCode !== null || app.child.signalCode !== null)
      ) {
        emit('COMPLETE')
        return true
      }
      await delay(50, undefined, { signal })
    }
  } catch {
    if (!signal.aborted) {
      emit('REJECT')
      return false
    }
  }
  emit('UNCONFIRMED')
  return false
}
