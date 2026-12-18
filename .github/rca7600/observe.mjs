import assert from 'node:assert/strict'
import { writeSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { connect } from 'node:net'
function refused(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.setTimeout(1500, () => socket.destroy())
    socket.once('connect', () => socket.destroy())
    socket.once('error', (e) => resolve(e.code === 'ECONNREFUSED'))
    socket.once('close', () => resolve(false))
  })
}
const emit = (i, code) => writeSync(3, 'R' + i + '_' + code + '\n')
const launches = new WeakMap()
const seen = new Set()
let index = -1
globalThis.rca = {
  stage: (code) => emit(index, code),
  async stopped(app, warning) {
    const child = app.child
    if (
      !warning &&
      launches.has(child) &&
      (child.exitCode === 0 || child.signalCode === 'SIGTERM')
    ) {
      if (await refused(launches.get(child))) {
        emit(index, 'REFUSED')
        return
      }
      emit(index, 'STILL_OPEN')
    } else emit(index, 'EXIT_REJECT')
    emit(index, 'STOP_NAMESPACE')
    process.exit(2)
  },
  target(target, port) {
    const url = target.webSocketDebuggerUrl
    const prefix = 'ws://127.0.0.1:' + port + '/devtools/page/'
    if (
      typeof url !== 'string' ||
      !url.startsWith(prefix) ||
      !/^[0-9A-Fa-f]{32}$/.test(url.slice(prefix.length)) ||
      url.slice(prefix.length) !== target.id ||
      seen.has(target.id)
    ) {
      emit(index, 'TARGET_REJECT')
      process.exit(2)
    }
    seen.add(target.id)
    emit(index, 'FRESH_TARGET')
  },
  watch(child, args) {
    const i = ++index
    const port = Number(args.find((a) => a.startsWith('--remote-debugging-port=')).split('=')[1])
    launches.set(child, port)
    emit(i, 'START')
    child.once('error', () => emit(i, 'SPAWN_ERROR'))
    child.once('exit', () => emit(i, 'DIRECT_EXIT'))
  }
}
const entry = pathToFileURL(process.argv[1]).href
registerHooks({
  load(url, context, next) {
    const result = next(url, context)
    if (url !== entry) return result
    let src = String(result.source)
    function add(anchor, extra, count = 1) {
      assert.equal(src.split(anchor).length - 1, count)
      src = src.replaceAll(anchor, anchor + '\n' + extra)
    }
    add(
      "const child = spawn(executable, args, { env, stdio: 'ignore' })",
      'globalThis.rca.watch(child,args)'
    )
    add(
      'const target = await waitForPageTarget(port)',
      "globalThis.rca.stage('TARGET');globalThis.rca.target(target,port)",
      2
    )
    assert.equal(src.split('throw new Error(`no CDP page target').length, 2)
    src = src.replace(
      'throw new Error(`no CDP page target',
      'globalThis.rca.stage("TARGET_TIMEOUT");throw new Error(`no CDP page target'
    )
    add(
      'opened = await pollPage(client, OPEN_FIRST_NOTE, WARM_UP_DEADLINE_MS)',
      "globalThis.rca.stage(opened?'SAVED':'NOT_SAVED')"
    )
    add(
      'const warning = await quit(app)',
      "await globalThis.rca.stopped(app,warning);globalThis.rca.stage(warning?'QUIT_TIMEOUT':'QUIT_RETURN')"
    )
    add('if (Date.now() > deadline) {', "globalThis.rca.stage('LOG_TIMEOUT')")
    add(
      'const renderer = await readRendererMetrics(target.webSocketDebuggerUrl)',
      "globalThis.rca.stage(Number.isFinite(renderer.noteReadableMs)?'MARK':'NO_MARK')"
    )
    add(
      'const record = buildRecord({ run, slice, t0, cdpAttachOffsetMs, renderer, appMtimeMs })',
      "globalThis.rca.stage(record.tier==='packaged'?'PACKAGED':'BAD_TIER')"
    )
    add('await warmUp({ executable, args, env })', "globalThis.rca.stage('WARM_OK')")
    add('console.log(reportPath)', "globalThis.rca.stage('REPORT')")
    return { ...result, source: src }
  }
})
