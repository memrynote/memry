// Screenshots of the layout verification matrix (#4339) and of the widget
// proof harness (#4921). Runs one test class on each simulator and extracts
// every PNG it attached into <out>/<simulator slug>/<variant>/<name>.png. The
// slug is the simulator's name in lower case with each run of other characters
// as a dash. By default the class is MemryUITests/TabletLayoutUITests, which
// attaches every main screen as <screen>-<portrait|landscape>.
//
//   node apps/ios/scripts/screenshot-matrix.mjs [options] [simulator name ...]
//
//   simulators   default: 'iPad Air 13-inch (M4)' 'iPad mini (A17 Pro)' 'iPhone 17'
//   --plan PLAN  Unit or UI, the test plan the class runs in (default: UI)
//   --class NAME TabletLayoutUITests (default), WidgetRenderTests and
//                EventActivityRenderTests (plan Unit) or WidgetPlacementUITests
//                (plan UI)
//   --out DIR    default: apps/ios/build/screenshots/<timestamp>
//   --test NAME  one test method only, such as testNote (repeatable)
//   --boot       boot a simulator that is shut down, and shut it down again
//   --help       this text
//
// Each class names its attachments by a pattern, and an attachment outside it
// fails the run and names the file. The widget classes run only on simulators
// named explicitly, each a tagged one ('iPhone 17 <tag>'), never a simulator
// named after its device type, and get the light pass only.
//
// Every simulator must already be booted, or the script fails: another agent
// may be using a shared one, so pass --boot only for a simulator you own. A
// simulator that is neither Booted nor Shutdown, such as Booting, fails the run.
// Every simulator gets the light pass at the default text size. The first one
// also gets a dark pass and a pass at the largest Dynamic Type size; each
// simulator's own appearance and text size are put back when its runs end,
// including after a failed xcodebuild and after SIGINT, SIGTERM or SIGHUP.
// Such a signal stops xcodebuild, starts no further variant or simulator, shuts
// down only a simulator this run booted, and exits with 128 plus the signal
// number (130 for Ctrl-C). Each simulator must be signed in to
// the staging test account: a signed-out run skips every test and the script
// fails. A run fails too when xcodebuild fails, the attachments cannot be
// exported, or the result bundle holds fewer tests than the class declares.
// Resizing a window (Split View, Stage Manager) is out of reach of XCUITest
// and stays a manual check.
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { constants } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
/// Each class's plan, the pattern its attachment names follow, and whether it
/// runs only on tagged simulators with the light pass. The placement tests sit
/// in the UI target but run from their own `Widgets` test plan, which the `UI`
/// plan skips, with `MEMRY_WIDGET_SIMULATOR=1` in the runner's environment.
const classes = {
  TabletLayoutUITests: { plan: 'UI', pattern: /^.+-(?:portrait|landscape)$/i, widget: false },
  WidgetRenderTests: {
    plan: 'Unit',
    pattern:
      /^[a-z0-9]+(?:-[a-z0-9]+)*-(?:small|medium|large|extra-large|circular|rectangular|inline)-[a-z0-9]+(?:-[a-z0-9]+)*-(?:light|dark|accented|vibrant|largest-type|redacted|privacy|luminance-reduced)$/,
    widget: true
  },
  EventActivityRenderTests: {
    plan: 'Unit',
    pattern:
      /^event-activity-(?:lock-screen|compact|minimal|expanded)-[a-z0-9]+(?:-[a-z0-9]+)*-(?:light|dark|largest-type|luminance-reduced|privacy|rtl)$/,
    widget: true
  },
  WidgetPlacementUITests: {
    plan: 'UI',
    pattern:
      /^[a-z0-9]+(?:-[a-z0-9]+)*-(?:small|medium|large|extra-large|circular|rectangular|inline)-[a-z0-9]+(?:-[a-z0-9]+)*$/,
    widget: true,
    testPlan: 'Widgets',
    env: { TEST_RUNNER_MEMRY_WIDGET_SIMULATOR: '1' }
  }
}
const targets = { Unit: 'MemryTests', UI: 'MemryUITests' }
const usage = head()

function head() {
  const lines = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n')
  return lines
    .slice(
      0,
      lines.findIndex((line) => !line.startsWith('//'))
    )
    .map((line) => line.replace(/^\/\/ ?/, ''))
    .join('\n')
}

class MatrixError extends Error {}

function fail(message) {
  throw new MatrixError(message)
}

/// A stop request. It is not a failed run: no handler of a single variant or
/// simulator may swallow it, so that nothing else starts.
class Interrupted extends MatrixError {
  constructor(signal) {
    super(`stopped by ${signal}`)
    this.signal = signal
  }
}

const stopSignals = ['SIGINT', 'SIGTERM', 'SIGHUP']
let stopped
let child

// spawnSync blocks the event loop, so a handler only runs while the long
// xcodebuild runs as an async child. A signal that arrives during a short
// simctl call is held until the next checkpoint().
for (const signal of stopSignals) {
  process.on(signal, () => {
    stopped ??= signal
    child?.kill(signal)
  })
}

/// Lets a pending signal handler run, then throws when a stop was requested.
async function checkpoint() {
  await new Promise((resolve) => setImmediate(resolve))
  if (stopped) throw new Interrupted(stopped)
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28 })
  if (result.error) fail(`${command}: ${result.error.message}`)
  if (stopSignals.includes(result.signal)) throw new Interrupted(result.signal)
  return result
}

/// A simctl call of the cleanup: a second Ctrl-C to the process group kills
/// the call, so it runs again once, and a signal never skips the rest.
function cleanup(...args) {
  let result = spawnSync('xcrun', ['simctl', ...args], { encoding: 'utf8' })
  if (result.signal) result = spawnSync('xcrun', ['simctl', ...args], { encoding: 'utf8' })
  return result
}

function simctl(...args) {
  const result = run('xcrun', ['simctl', ...args])
  if (result.status !== 0) fail(`simctl ${args.join(' ')}: ${result.stderr.trim()}`)
  return result.stdout.trim()
}

function device(name) {
  const { devices } = JSON.parse(simctl('list', 'devices', 'available', '-j'))
  const matches = Object.values(devices)
    .flat()
    .filter((entry) => entry.name === name)
  if (matches.length !== 1) fail(`expected one simulator named '${name}', found ${matches.length}`)
  return matches[0]
}

async function xcodebuild(action, destination, log, extra = []) {
  await checkpoint()
  const plan = testClass.testPlan ?? values.plan
  const args = [action, '-project', project, '-scheme', 'Memry', '-testPlan', plan]
  args.push('-destination', destination, '-derivedDataPath', derivedData, ...extra)
  const output = []
  const { status, signal } = await new Promise((resolve, reject) => {
    child = spawn('xcodebuild', args, { env: { ...process.env, ...testClass.env } })
    child.stdout.on('data', (chunk) => output.push(chunk))
    child.stderr.on('data', (chunk) => output.push(chunk))
    child.on('error', (error) => reject(new MatrixError(`xcodebuild: ${error.message}`)))
    child.on('close', (code, closedBy) => resolve({ status: code, signal: closedBy }))
  }).finally(() => {
    child = undefined
  })
  mkdirSync(path.dirname(log), { recursive: true })
  writeFileSync(log, Buffer.concat(output))
  if (stopSignals.includes(signal)) throw new Interrupted(signal)
  await checkpoint()
  return status === 0
}

/// The simulator, when this run may use it: Booted, or Shutdown with --boot.
function bootable(name) {
  const found = device(name)
  if (found.state === 'Booted' || (found.state === 'Shutdown' && values.boot)) return found
  if (found.state === 'Shutdown') {
    fail(`'${name}' is not booted: boot it, or pass --boot to let the script boot and shut it down`)
  }
  fail(`'${name}' is ${found.state}: wait until it is Booted or Shutdown`)
}

/// Extracts every PNG attachment as <name>.png and returns the run's counts
/// from the result bundle. Throws when the bundle cannot be read; an attachment
/// whose name is outside the class's pattern, or repeats one, is counted in
/// `misnamed` and named on stderr.
function extract(bundle, folder) {
  const raw = path.join(folder, 'raw')
  const exported = run('xcrun', [
    'xcresulttool',
    'export',
    'attachments',
    '--path',
    bundle,
    '--output-path',
    raw
  ])
  const manifestPath = path.join(raw, 'manifest.json')
  if (exported.status !== 0 || !existsSync(manifestPath)) {
    fail(`could not export the attachments of ${bundle}: ${exported.stderr.trim()}`)
  }
  let files = 0
  let misnamed = 0
  const seen = new Set()
  for (const test of JSON.parse(readFileSync(manifestPath, 'utf8'))) {
    for (const attachment of test.attachments) {
      // A failure's own attachments (hierarchy, recording, screenshot) and
      // anything that is not a PNG stay in the bundle.
      if (attachment.isAssociatedWithFailure) continue
      if (!/\.png$/i.test(attachment.exportedFileName)) continue
      // The human readable name is the attachment's name plus a suffix.
      const readable = attachment.suggestedHumanReadableName
      const name = /^(.+)_\d+_[0-9A-F-]+\.png$/i.exec(readable)?.[1]
      if (!name || !testClass.pattern.test(name) || seen.has(name)) {
        const reason = seen.has(name)
          ? 'repeats a name'
          : `is outside the pattern of ${values.class}`
        console.error(`${bundle}: ${readable} (${test.testIdentifier}) ${reason}`)
        misnamed += 1
        continue
      }
      seen.add(name)
      renameSync(path.join(raw, attachment.exportedFileName), path.join(folder, `${name}.png`))
      files += 1
    }
  }
  rmSync(raw, { recursive: true, force: true })
  const summary = run('xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', bundle])
  if (summary.status !== 0)
    fail(`could not read the results of ${bundle}: ${summary.stderr.trim()}`)
  const { passedTests = 0, failedTests = 0, skippedTests = 0 } = JSON.parse(summary.stdout)
  return { files, misnamed, passedTests, failedTests, skippedTests }
}

/// One simulator's runs. The simulator's own appearance and text size are put
/// back, and a simulator this call booted is shut down, however the runs end.
async function runSimulator(name, index) {
  const { udid: id, state } = bootable(name)
  const booted = state === 'Shutdown'
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  let healthy = true
  let original
  try {
    if (booted) simctl('boot', id)
    simctl('bootstatus', id, '-b')
    original = {
      appearance: simctl('ui', id, 'appearance'),
      size: simctl('ui', id, 'content_size')
    }
    for (const variant of index === 0 ? variants : variants.slice(0, 1)) {
      const folder = path.join(out, slug, variant.name)
      const bundle = path.join(folder, 'result.xcresult')
      rmSync(folder, { recursive: true, force: true })
      mkdirSync(folder, { recursive: true })
      try {
        await checkpoint()
        simctl('ui', id, 'appearance', variant.appearance)
        simctl('ui', id, 'content_size', variant.size)
        const ok = await xcodebuild(
          'test-without-building',
          `id=${id}`,
          path.join(folder, 'xcodebuild.log'),
          ['-resultBundlePath', bundle, ...tests.map((test) => `-only-testing:${test}`)]
        )
        const counts = extract(bundle, folder)
        const ran = counts.passedTests + counts.failedTests + counts.skippedTests
        console.log(
          `${name} ${variant.name}: ${counts.files} screenshots, ${counts.misnamed} misnamed, ` +
            `${counts.passedTests} passed, ` +
            `${counts.failedTests} failed, ${counts.skippedTests} skipped -> ${folder}`
        )
        if (ran !== expectedTests) {
          console.error(
            `${name} ${variant.name}: expected ${expectedTests} tests, the bundle has ${ran}`
          )
        }
        if (
          !ok ||
          counts.failedTests > 0 ||
          counts.skippedTests > 0 ||
          counts.files === 0 ||
          counts.misnamed > 0 ||
          ran !== expectedTests
        ) {
          healthy = false
        }
      } catch (error) {
        if (error instanceof Interrupted) throw error
        console.error(`${name} ${variant.name}: ${error.message}`)
        healthy = false
      }
    }
  } finally {
    if (original) {
      for (const [setting, key] of [
        ['appearance', 'appearance'],
        ['content_size', 'size']
      ]) {
        const put = cleanup('ui', id, setting, original[key])
        if (put.status !== 0) {
          console.error(
            `${name}: could not restore ${setting} to ${original[key]}: ${put.stderr.trim()}`
          )
          healthy = false
        }
      }
    }
    if (booted) cleanup('shutdown', id)
  }
  return healthy
}

let options
try {
  options = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      plan: { type: 'string', default: 'UI' },
      class: { type: 'string', default: 'TabletLayoutUITests' },
      test: { type: 'string', multiple: true, default: [] },
      boot: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  })
} catch (error) {
  console.error(`screenshot-matrix: ${error.message}\n\n${usage}`)
  process.exit(1)
}
if (options.values.help) {
  console.log(usage)
  process.exit(0)
}
const { values, positionals } = options
const simulators = positionals.length
  ? positionals
  : ['iPad Air 13-inch (M4)', 'iPad mini (A17 Pro)', 'iPhone 17']
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const out = path.resolve(values.out ?? path.join(root, 'apps/ios/build/screenshots', stamp))
const derivedData = path.join(root, 'apps/ios/build/dd')
let tests
let expectedTests
const project = path.join(root, 'apps/ios/Memry.xcodeproj')
const testClass = classes[values.class]
const target = targets[values.plan]
const variants = [
  { name: 'light', appearance: 'light', size: 'large' },
  { name: 'dark', appearance: 'dark', size: 'large' },
  { name: 'largest-type', appearance: 'light', size: 'accessibility-extra-extra-extra-large' }
].slice(0, testClass?.widget ? 1 : undefined)

try {
  // `iPhone 17 Pro` runs Kaan's `pnpm dev:mobile` (apps/ios/AGENTS.md).
  if (simulators.includes('iPhone 17 Pro')) fail("never run on 'iPhone 17 Pro'")
  if (!target) fail(`--plan must be Unit or UI, not '${values.plan}'`)
  if (!testClass) fail(`no attachment pattern for '${values.class}': add the class to \`classes\``)
  if (testClass.plan !== values.plan) fail(`${values.class} runs in --plan ${testClass.plan}`)
  if (testClass.widget) {
    // A placed widget stays on the Home Screen: only a simulator this agent
    // created and tagged may hold one.
    if (!positionals.length) fail(`${values.class} needs explicit simulators: 'iPhone 17 <tag>'`)
    const { devicetypes } = JSON.parse(simctl('list', 'devicetypes', '-j'))
    const shared = simulators.filter((name) => devicetypes.some((type) => type.name === name))
    if (shared.length)
      fail(`${values.class} runs only on tagged simulators, not ${shared.join(', ')}`)
  }
  const source = path.join(root, 'apps/ios', target, `${values.class}.swift`)
  if (!existsSync(source)) fail(`no ${values.class}.swift in ${target}`)
  // The class's file and its `<class>+<topic>.swift` extensions.
  const sources = [source].concat(
    readdirSync(path.dirname(source))
      .filter((file) => file.startsWith(`${values.class}+`) && file.endsWith('.swift'))
      .map((file) => path.join(path.dirname(source), file))
  )
  const declared = sources.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/^\s*func (test\w+)\(/gm)].map((match) => match[1])
  )
  tests = values.test.length
    ? values.test.map((name) => `${target}/${values.class}/${name}`)
    : [`${target}/${values.class}`]
  expectedTests = values.test.length ? new Set(values.test).size : declared.length
  const unknown = values.test.filter((name) => !declared.includes(name))
  if (unknown.length) fail(`no such test in ${values.class}: ${unknown.join(', ')}`)
  for (const name of simulators) bootable(name)
  const first = device(simulators[0]).udid
  console.log(`building for testing (log: ${out}/build.log)`)
  if (!(await xcodebuild('build-for-testing', `id=${first}`, path.join(out, 'build.log')))) {
    fail(`build failed, see ${out}/build.log`)
  }
  let healthy = true
  for (const [index, name] of simulators.entries()) {
    if (!(await runSimulator(name, index))) healthy = false
  }
  if (!healthy) {
    fail('a run failed or skipped: read its xcodebuild.log or open its result.xcresult')
  }
  console.log(`done: ${out}`)
} catch (error) {
  if (!(error instanceof MatrixError)) throw error
  console.error(`screenshot-matrix: ${error.message}`)
  process.exitCode = error instanceof Interrupted ? 128 + constants.signals[error.signal] : 1
}
