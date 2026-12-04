#!/usr/bin/env node

// Lists the Electron renderer commits a main -> feat/tauri-v2 sync brings and whether
// the Tauri renderer copy already has each one. Each commit's renderer patch is applied
// to apps/desktop-tauri/src/renderer in a scratch index built from --against (HEAD by
// default): the reverse patch applies = ported, the forward patch applies = missing,
// neither = needs-review, and a needs-review row tags each file with its own result.
//
//   node scripts/list-renderer-ports.mjs <merge-sha | from..to> [--against <ref>]

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const ELECTRON_RENDERER = 'apps/desktop/src/renderer'
const TAURI_RENDERER = 'apps/desktop-tauri/src/renderer'
const USAGE = 'usage: node scripts/list-renderer-ports.mjs <merge-sha | from..to> [--against <ref>]'

function git(args, options = {}) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options })
}

// The patch of one commit under the Electron renderer, with paths relative to it.
function rendererPatch(sha, file) {
  const args = ['show', '--format=', '--binary', '--no-renames', `--relative=${ELECTRON_RENDERER}`]
  return git(file ? [...args, sha, '--', `${ELECTRON_RENDERER}/${file}`] : [...args, sha])
}

function applies(patch, reverse, env) {
  const args = ['apply', '--cached', '--check', '--whitespace=nowarn']
  args.push(`--directory=${TAURI_RENDERER}`, ...(reverse ? ['--reverse'] : []))
  try {
    git(args, { input: patch, env, stdio: ['pipe', 'ignore', 'ignore'] })
    return true
  } catch {
    return false
  }
}

function classify(patch, env) {
  if (applies(patch, true, env)) return 'ported'
  if (applies(patch, false, env)) return 'missing'
  return 'needs-review'
}

function resolveRange(spec) {
  if (spec.includes('..')) return spec
  const parents = git(['rev-list', '--parents', '-n', '1', spec]).trim().split(' ').slice(1)
  if (parents.length < 2) {
    throw new Error(`${spec} is not a merge commit; pass a merge sha or a <from>..<to> range`)
  }
  return `${spec}^1..${spec}`
}

function listRendererPorts(spec, against) {
  const range = resolveRange(spec)
  const shas = git(['rev-list', '--no-merges', '--reverse', range, '--', ELECTRON_RENDERER])
    .split('\n')
    .filter(Boolean)

  try {
    git(['cat-file', '-e', `${against}:${TAURI_RENDERER}`], { stdio: 'ignore' })
  } catch {
    throw new Error(
      `--against ${against} has no ${TAURI_RENDERER}; pass a feat/tauri-v2 ref, such as the sync merge sha`
    )
  }

  const indexDir = mkdtempSync(join(tmpdir(), 'renderer-ports-'))
  const env = { ...process.env, GIT_INDEX_FILE: join(indexDir, 'index') }
  try {
    git(['read-tree', against], { env })
    return shas.map((sha) => {
      const subject = git(['show', '-s', '--format=%s', sha]).trim()
      const files = git([
        'show',
        '--format=',
        '--name-only',
        '--no-renames',
        '--relative=' + ELECTRON_RENDERER,
        sha
      ])
        .split('\n')
        .filter(Boolean)
      const status = classify(rendererPatch(sha), env)
      const fileCells =
        status === 'needs-review'
          ? files.map((file) => `${file} (${classify(rendererPatch(sha, file), env)})`)
          : files
      return { sha: sha.slice(0, 10), subject, files: fileCells, status }
    })
  } finally {
    rmSync(indexDir, { recursive: true, force: true })
  }
}

function cell(text) {
  return text.replaceAll('|', '\\|')
}

function toMarkdown(rows) {
  const lines = ['| sha | subject | files | status |', '|---|---|---|---|']
  for (const { sha, subject, files, status } of rows) {
    lines.push(`| \`${sha}\` | ${cell(subject)} | ${cell(files.join(', '))} | ${status} |`)
  }
  return lines.join('\n')
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { against: { type: 'string', default: 'HEAD' } }
})
if (positionals.length !== 1) {
  console.error(USAGE)
  process.exit(2)
}
try {
  const rows = listRendererPorts(positionals[0], values.against)
  console.log(rows.length === 0 ? 'No Electron renderer commits in this range.' : toMarkdown(rows))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
