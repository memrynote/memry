#!/usr/bin/env node
/**
 * Fails when a file the vector generators import lies outside the paths that run the
 * `Editor crypto CI gate` (the `include` regex of .github/workflows/editor-crypto-gates.yml).
 *
 * The gate runs `vectors:check` for packages/contracts and packages/i18n only when a pull request
 * or a merge group changes a protected path. The contracts generator builds its vectors from
 * production code in other packages and in apps/desktop, so a change there can move the output;
 * if that path is not protected, the stale vectors reach feat unchecked. This runs each generator
 * in `--check` mode under tsx, records every module it imports, and reports each workspace file
 * the regex misses. A new import always comes from a file the generator already loads, and that
 * file's path runs the gate, so the check runs whenever the set of inputs grows.
 *
 *   node scripts/check-vector-inputs.mjs
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const repoRoot = resolve(dirname(SELF), '..')
const WORKFLOW = '.github/workflows/editor-crypto-gates.yml'
const GENERATORS = [
  'packages/contracts/scripts/gen-protocol-vectors.ts',
  'packages/i18n/scripts/gen-i18n-vectors.ts'
]

// Preload role: this file is the generator's second `--import`, after the package's own tsx. It
// records every module URL that `import` or `require` resolves and writes them to the file the
// parent names.
const recordTo = process.env.VECTOR_INPUTS_OUT
if (recordTo) {
  const imported = new Set()
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context)
      imported.add(resolved.url)
      return resolved
    }
  })
  process.on('exit', () => writeFileSync(recordTo, [...imported].join('\n')))
} else {
  const workflow = readFileSync(join(repoRoot, WORKFLOW), 'utf8')
  const match = workflow.match(/^\s+include: '(.+)'$/m)
  const pathsBlock = workflow.match(/^ {4}paths:\n((?: {6}(?:- '[^']+'|#.*)\n)+)/m)
  if (!match || !pathsBlock) {
    console.error(
      `check-vector-inputs: no \`include:\` regex or \`push.paths\` list in ${WORKFLOW}`
    )
    process.exit(1)
  }
  const include = new RegExp(match[1])
  // `push.paths` globs: `**` crosses directories, `*` does not.
  const pushPaths = [...pathsBlock[1].matchAll(/- '([^']+)'/g)].map(
    ([, glob]) =>
      new RegExp(
        `^${glob
          .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\*\*/g, '\0')
          .replace(/\*/g, '[^/]*')
          .replace(/\0/g, '.*')}$`
      )
  )
  const covered = (file) => include.test(file) && pushPaths.some((glob) => glob.test(file))
  const scratch = mkdtempSync(join(tmpdir(), 'vector-inputs-'))
  const uncovered = new Set()
  let failed = false
  try {
    for (const generator of GENERATORS) {
      const out = join(scratch, 'imports.txt')
      const packageDir = join(repoRoot, generator.split('/scripts/')[0])
      const tsx = createRequire(join(packageDir, 'package.json')).resolve('tsx')
      const run = spawnSync(
        process.execPath,
        [
          '--import',
          pathToFileURL(tsx).href,
          '--import',
          pathToFileURL(SELF).href,
          join(repoRoot, generator),
          '--check'
        ],
        {
          cwd: packageDir,
          env: { ...process.env, VECTOR_INPUTS_OUT: out },
          stdio: ['ignore', 'inherit', 'inherit']
        }
      )
      if (run.status !== 0) {
        console.error(`check-vector-inputs: ${generator} --check exited with ${run.status}`)
        failed = true
        continue
      }
      const recorded = readFileSync(out, 'utf8').split('\n')
      // A recorder that saw no imports would find nothing uncovered and pass.
      if (!recorded.includes(pathToFileURL(join(repoRoot, generator)).href)) {
        console.error(`check-vector-inputs: the recorder did not see ${generator} itself load`)
        failed = true
        continue
      }
      for (const url of recorded) {
        if (!url.startsWith('file:')) continue
        const file = relative(repoRoot, fileURLToPath(url)).split(sep).join('/')
        if (file.startsWith('..') || file.split('/').includes('node_modules')) continue
        if (!covered(file)) uncovered.add(file)
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  if (uncovered.size > 0) {
    console.error(
      `check-vector-inputs: the vector generators import files a change to which does not run the gate.\n` +
        `Add their paths to \`push.paths\` and the \`include\` regex of ${WORKFLOW}:\n` +
        [...uncovered]
          .toSorted((a, b) => a.localeCompare(b))
          .map((file) => `  ${file}\n`)
          .join('')
    )
    failed = true
  }
  if (failed) process.exit(1)
  console.log('check-vector-inputs: every generator input runs the gate')
}
