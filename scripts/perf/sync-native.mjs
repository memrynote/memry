// Loaded in the Vitest process and its forks. Keep pnpm's package/version
// selection (including both classic-level versions), but load only Node builds.
import { accessSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const key = `${process.platform}-${process.arch}-node-abi${process.versions.modules}`
const cache = path.join(root, 'apps/desktop/node_modules/.native-cache', key)
accessSync(path.join(cache, '.complete'))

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
    const cached = path.join(cache, dir, '../..', path.basename(file))
    accessSync(cached)
    return { ...result, url: pathToFileURL(cached).href }
  }
})
