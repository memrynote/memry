// Loaded in the Vitest process and its forks. Keep pnpm's package/version
// selection (including both classic-level versions), but load only Node builds.
import { execFileSync } from 'node:child_process'
import { accessSync, cpSync, existsSync, readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const key = `${process.platform}-${process.arch}-node-abi${process.versions.modules}`
const cache = path.join(root, 'apps/desktop/node_modules/.native-cache', key)
const scratch = process.env.MEMRY_PERF_SYNC_DIR
const privateRoot = scratch && path.join(scratch, key)
const warm = existsSync(path.join(cache, '.complete'))

// Prepare once, before Vitest forks. node-gyp rebuild deletes build/ in its
// working directory, so only give it fresh copies and local Node headers.
if (import.meta.main && !warm) {
  if (!privateRoot) throw new Error('run-sync-pass.mjs required')
  const headers = path.resolve(process.execPath, '../..')
  accessSync(path.join(headers, 'include/node/node.h'))
  const store = 'node_modules/.pnpm'
  for (const id of readdirSync(path.join(root, store))) {
    const name = id.split('@')[0]
    if (!['better-sqlite3', 'keytar', 'classic-level'].includes(name)) continue
    const relative = path.join(store, id, 'node_modules', name)
    const source = path.join(root, relative)
    const cwd = path.join(privateRoot, relative)
    cpSync(source, cwd, {
      recursive: true,
      filter: (file) =>
        file !== path.join(source, 'build') && file !== path.join(source, 'node_modules')
    })
    execFileSync(
      process.execPath,
      [path.join(root, 'node_modules/node-gyp/bin/node-gyp.js'), 'rebuild', `--nodedir=${headers}`],
      { cwd, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.dirname(source) } }
    )
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context)
    if (!result.url.endsWith('.node')) return result
    const file = fileURLToPath(result.url)
    const relative = path.relative(root, file).split(path.sep).join('/')
    if (!/^node_modules\/\.pnpm\/(better-sqlite3|keytar|classic-level)@/.test(relative))
      return result
    const dir = path.dirname(relative)
    if (!dir.endsWith('/build/Release')) throw new Error('expected a built desktop native module')
    const cached =
      !warm && privateRoot
        ? path.join(privateRoot, relative)
        : path.join(cache, dir, '../..', path.basename(file))
    accessSync(cached)
    return { ...result, url: pathToFileURL(cached).href }
  }
})
