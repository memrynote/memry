import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { arm } from './scripts/perf/scope.mjs'
import { once } from 'node:events'

export function prepare(exe, args, env, port) {
  return arm([process.execPath, fileURLToPath(import.meta.url)], exe, args, env, port, 2500)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , , exe, ...args] = process.argv
  if (exe !== fileURLToPath(new URL('./fake.AppImage', import.meta.url))) process.exit(1)
  process.stdin.setEncoding('ascii')
  console.log('ready')
  const [go] = await once(process.stdin, 'data')
  if (go !== 'G') process.exit(2)
  const wrapper = spawn(exe, args, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exit = once(wrapper, 'exit')
  const [q] = await once(process.stdin, 'data')
  if (q !== 'Q') process.exit(3)
  wrapper.send('quit')
  const [code] = await exit
  if (code !== 0) process.exit(4)
  console.log('reaped')
}
