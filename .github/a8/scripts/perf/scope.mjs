import { spawn } from 'node:child_process'
import { readlinkSync } from 'node:fs'
import { createConnection } from 'node:net'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

async function bounded(promise, ms) {
  const cancel = new AbortController()
  try {
    return await Promise.race([
      promise,
      delay(ms, null, { signal: cancel.signal }).then(() => {
        throw Error('scope deadline')
      })
    ])
  } finally {
    cancel.abort()
  }
}

export function refused(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(1000, () => socket.destroy(Error('refusal timeout')))
    socket.once('connect', () => {
      socket.destroy()
      reject(Error('listener survived'))
    })
    socket.once('error', (e) => (e.code === 'ECONNREFUSED' ? resolve() : reject(e)))
  })
}

export async function prepare(executable, args, env, port) {
  if (process.platform !== 'linux' || !executable.endsWith('.AppImage') || !process.getuid())
    throw Error('requires non-root Linux AppImage')
  const init = fileURLToPath(new URL('./init.py', import.meta.url))
  const command = [
    '/usr/bin/unshare',
    '--user',
    '--map-user=' + process.getuid(),
    '--map-group=' + process.getgid(),
    '--pid',
    '--fork',
    '--mount-proc',
    '--kill-child',
    '/usr/bin/python3',
    '-I',
    '-B',
    init,
    readlinkSync('/proc/self/ns/pid')
  ]
  return arm(command, executable, args, env, port, 20000)
}

export async function arm([bin, ...prefix], executable, args, env, port, grace) {
  const child = spawn(bin, [...prefix, String(port), executable, ...args], {
    env,
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve(-1))
    child.once('exit', (code) => resolve(code))
  })
  child.stdin.on('error', () => child.stdin.destroy())
  async function expect(word) {
    const { value } = await lines.next()
    if (value !== word) throw Error('scope rejected ' + word + ': ' + (value ?? 'EOF'))
  }
  async function abort() {
    child.stdin.destroy()
    child.kill('SIGKILL')
    await bounded(exited, 3000)
  }
  try {
    await bounded(expect('ready'), 5000)
    await refused(port)
  } catch (error) {
    await abort()
    throw error
  }
  return {
    child,
    start() {
      child.stdin.write('G')
    },
    async stop() {
      try {
        child.stdin.end('Q')
        await bounded(expect('reaped'), grace)
        if ((await bounded(exited, 3000)) !== 0) throw Error('unexpected supervisor exit')
        await refused(port)
      } catch (error) {
        await abort()
        throw error
      }
    }
  }
}
