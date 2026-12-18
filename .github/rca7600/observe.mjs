import { writeSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { get } from 'node:http'
import assert from 'node:assert/strict'
const emit = (i, code) => writeSync(3, 'R' + i + '_' + code + '\n')
export function probe(port, i) {
  let done = false
  const finish = (code) => {
    if (!done) {
      done = true
      emit(i, code)
    }
  }
  const req = get({ host: '127.0.0.1', port, path: '/json/list', agent: false }, (res) => {
    let body = ''
    res.on('error', () => finish('OLD_UNKNOWN'))
    res.on('data', (chunk) => {
      body += chunk
      if (body.length > 262144) req.destroy()
    })
    res.on('end', () => {
      try {
        const pages = JSON.parse(body)
        finish(
          res.statusCode === 200 && Array.isArray(pages) && pages.some((t) => t.type === 'page')
            ? 'OLD_PAGE'
            : 'OLD_UNKNOWN'
        )
      } catch {
        finish('OLD_UNKNOWN')
      }
    })
  })
  req.on('error', (e) => finish(e.code === 'ECONNREFUSED' ? 'OLD_CLOSED' : 'OLD_UNKNOWN'))
  setTimeout(() => {
    if (!done) {
      finish('OLD_UNKNOWN')
      req.destroy()
    }
  }, 500).unref()
}
let index = -1
globalThis.rca = {
  stage: (code) => emit(index, code),
  watch(child, args) {
    const i = ++index
    const port = Number(args.find((a) => a.startsWith('--remote-debugging-port=')).split('=')[1])
    emit(i, 'START')
    child.once('error', () => emit(i, 'SPAWN_ERROR'))
    child.once('exit', (_, signal) => {
      emit(i, 'WRAPPER_EXIT')
      if (signal === 'SIGTERM') emit(i, 'WRAPPER_TERM')
      if (i < 5) setTimeout(() => probe(port, i), 1000).unref()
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
    add('const target = await waitForPageTarget(port)', "globalThis.rca.stage('TARGET')", 2)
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
    return { ...result, source: src }
  }
})
