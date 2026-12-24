// The memrynote CLI of the checkout being filmed, so seeded data is what that build itself writes:
// the Rust `memrynote-cli` binary (crates/memrynote-cli) from `cargo build -p memrynote-cli`, or
// MEMRY_CLI=<binary>. Its commands and flags: crates/memrynote-cli/src/.
//
// Every run uses one temp app data folder, never the user's: the CLI keeps its vault registry
// there, and a write needs `device-id.pub`, which only the app leaves. The seed leaves a fixed
// device key there instead. The empty MEMRY_ELECTRON_PROFILE_DIR keeps the CLI's migration guard
// from finding the user's Electron profile.
import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const BUILD = 'cargo build --manifest-path crates/Cargo.toml -p memrynote-cli'
// The device key of the CLI's golden scenarios (crates/memrynote-cli/tests/golden).
const DEVICE_KEY = '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n'

let env
/** The CLI's environment: this process's, with the temp app data folder. */
export function cliEnv() {
  if (!env) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-cli-'))
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
    const data = path.join(dir, 'appdata')
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'device-id.pub'), DEVICE_KEY)
    fs.mkdirSync(path.join(dir, 'electron-profile'))
    env = {
      ...process.env,
      MEMRY_APP_DATA_DIR: data,
      MEMRY_ELECTRON_PROFILE_DIR: path.join(dir, 'electron-profile')
    }
  }
  return env
}

/** The checkout's CLI binary. Throws with the build command when it is missing. */
export function cliBinary(app) {
  const name = process.platform === 'win32' ? 'memrynote-cli.exe' : 'memrynote-cli'
  const binary = process.env.MEMRY_CLI ?? path.join(app, 'crates/target/debug', name)
  if (!fs.existsSync(binary))
    throw new Error(`No memrynote CLI at ${binary}. Run in ${app}: ${BUILD}`)
  const head =
    execFileSync('git', ['-C', app, 'log', '-1', '--format=%ct'], { encoding: 'utf8' }) * 1000
  if (!process.env.MEMRY_CLI && fs.statSync(binary).mtimeMs < head)
    console.warn(`warning: ${binary} is older than HEAD; run ${BUILD} to seed with the current CLI`)
  return binary
}

/** `(...args) => parsed --json output` of the checkout's CLI on `vault`. */
export function cliFor(app, vault) {
  const binary = cliBinary(app)
  return (...args) => {
    const r = spawnSync(binary, ['--vault', vault, '--json', ...args], {
      env: cliEnv(),
      encoding: 'utf8',
      maxBuffer: 64 << 20
    })
    if (r.status !== 0) throw new Error(`memrynote ${args.join(' ')}\n${r.stderr || r.stdout}`)
    return r.stdout.trim() ? JSON.parse(r.stdout) : null
  }
}
