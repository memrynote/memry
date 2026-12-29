import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync } from 'node:fs'
import { constants } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { reserveSimulator } from './simulator-reservation.mjs'

const root = resolve(import.meta.dirname, '../../..')
const build = join(root, 'apps/ios/build')
const plans = new Map([
  ['MemryTests', 'Unit'],
  ['MemryUITests', 'UI'],
  ['MemryConformanceTests', 'Conformance']
])
const usage = `node apps/ios/scripts/verify.mjs [--model NAME] [--runtime ID] [--edit EXECUTABLE]
  test Target/Suite[/method] | ui -- COMMAND [ARG ...]`

let stopped
let hook
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopped ??= signal
    if (hook) {
      try {
        process.kill(-hook, signal)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  })
}

async function checkpoint() {
  await setImmediate()
  if (stopped) throw new Error(`Stopped by ${stopped}`)
}

function checkTests(out, udid) {
  const bundle = join(out, 'test.xcresult')
  const summary = JSON.parse(
    execFileSync('xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', bundle])
  )
  const { passedTests, failedTests, skippedTests, devicesAndConfigurations } = summary
  console.log(`${passedTests} passed, ${failedTests} failed, ${skippedTests} skipped`)
  if (
    devicesAndConfigurations?.length !== 1 ||
    devicesAndConfigurations[0].device.deviceId !== udid ||
    !(passedTests > 0) ||
    failedTests !== 0 ||
    skippedTests !== 0
  ) {
    throw new Error(`Check the selected test, destination and fixture in ${bundle}`)
  }
}

async function verify() {
  const {
    values,
    positionals: [mode, ...args]
  } = parseArgs({
    allowPositionals: true,
    options: { model: { type: 'string' }, runtime: { type: 'string' }, edit: { type: 'string' } }
  })
  const [selector] = args
  const plan = plans.get(selector?.split('/')[0])
  if (mode === 'test') {
    if (args.length !== 1 || !plan || !/^\w+\/\w+(?:\/\w+)?$/.test(selector)) throw new Error(usage)
  } else if (mode !== 'ui' || !args.length) throw new Error(usage)

  mkdirSync(build, { recursive: true })
  const lock = openSync(join(build, 'verify.lock'), 'a')
  try {
    execFileSync('lockf', ['-s', '-t', '0', '3'], { stdio: ['ignore', 'inherit', 'inherit', lock] })
  } catch (error) {
    if (error.status === 75) throw new Error('Verification in progress. Use a separate worktree.')
    throw error
  }
  const { udid, name, fd: receipt, release } = reserveSimulator(values)
  const env = { ...process.env, UDID: udid, SIMULATOR_NAME: name }

  // Drain a gated build before releasing its destination. Only inspection and edit
  // commands run in a process group we interrupt ourselves.
  async function run([command, ...args], log) {
    await checkpoint()
    const fd = log && openSync(log, 'w')
    try {
      const child = spawn(command, args, {
        cwd: root,
        env,
        detached: true,
        // If the parent dies, keep both locks until the active command exits.
        stdio: ['ignore', fd ?? 'inherit', fd ?? 'inherit', lock, receipt]
      })
      if (!log) hook = child.pid
      await new Promise((accept, reject) => {
        child.on('error', reject)
        child.on('close', (code, signal) => {
          if (code === 0) accept()
          else reject(new Error(`${command} exited ${signal ?? code}${log ? `; see ${log}` : ''}`))
        })
      })
    } finally {
      hook = undefined
      if (log) closeSync(fd)
    }
    await checkpoint()
  }
  try {
    console.log(`Reserved ${name} (${udid})`)
    for (const edit of values.edit ? [false, true] : [false]) {
      const out = mkdtempSync(join(build, 'verify-'))
      env.OUT = out
      console.log(`Results: ${out}`)
      if (edit) await run([values.edit])
      const command = [
        process.env.MEMRY_IOS_BUILD_RUNNER || 'bash',
        'apps/ios/scripts/verify-build.sh'
      ]
      if (mode === 'test') command.push(plan, selector)
      await run(command, join(out, 'xcodebuild.log'))
      if (!existsSync(join(out, 'build.xcresult'))) throw new Error(`No build result in ${out}`)
      if (mode === 'test') {
        checkTests(out, udid)
        continue
      }
      const app = join(build, 'dd/Build/Products/Debug-iphonesimulator/Memry.app')
      const bundle = 'com.memrynote.app'
      await run(['xcrun', 'simctl', 'bootstatus', udid, '-b'])
      await run(['xcrun', 'simctl', 'install', udid, app])
      const installed = execFileSync('xcrun', ['simctl', 'get_app_container', udid, bundle], {
        encoding: 'utf8'
      }).trim()
      execFileSync('cmp', [join(app, 'Memry.debug.dylib'), join(installed, 'Memry.debug.dylib')])
      await run(['xcrun', 'simctl', 'launch', '--terminate-running-process', udid, bundle])
      await run(args)
      await run(['xcrun', 'simctl', 'io', udid, 'screenshot', join(out, 'screen.png')])
    }
  } finally {
    release()
    closeSync(lock)
  }
}

try {
  await verify()
} catch (error) {
  console.error(`verify: ${error.message}`)
  process.exitCode = stopped ? 128 + constants.signals[stopped] : 1
}
