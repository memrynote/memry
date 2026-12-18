import { writeSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { closeOwned } from './close.mjs'
import assert from 'node:assert/strict'
const emit = (i, code) => writeSync(3, 'R' + i + '_' + code + '\n')
const launches = new WeakMap()
const seen = new Set()
let index = -1
globalThis.rca = {
  stage: (code) => emit(index, code),
  async stop(app) {
    const info = launches.get(app.child)
    if (!info || !(await closeOwned({ child: app.child, ...info }, (code) => emit(index, code)))) {
      emit(index, 'STOP_NAMESPACE')
      process.exit(2)
    }
    return null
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
    const profile = args
      .find((a) => a.startsWith('--user-data-dir='))
      .slice('--user-data-dir='.length)
    launches.set(child, { port, profile })
    emit(i, 'START')
    child.once('error', () => emit(i, 'SPAWN_ERROR'))
    child.once('exit', (_, signal) => {
      emit(i, 'WRAPPER_EXIT')
      if (signal === 'SIGTERM') emit(i, 'WRAPPER_TERM')
    })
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
      "globalThis.rca.stage(warning?'QUIT_TIMEOUT':'QUIT_RETURN')"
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
    assert.equal(src.split('const warning = await quit(app)').length, 2)
    src = src.replace(
      'const warning = await quit(app)',
      'const warning = await globalThis.rca.stop(app)'
    )
    return { ...result, source: src }
  }
})
