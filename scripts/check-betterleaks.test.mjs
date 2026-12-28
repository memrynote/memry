import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const scanner = fileURLToPath(new URL('./check-betterleaks.sh', import.meta.url))

test('blocks MCP literals in the index and CI diff without logging values', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'memry-betterleaks-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  )
  const options = { cwd, env, encoding: 'utf8' }
  const git = (...args) => execFileSync('git', args, options).trim()
  const scan = (...args) => spawnSync('bash', [scanner, ...args], options)
  git('init', '-q')
  const base = git('write-tree')
  const context = 'ctx7sk-' + 'a'.repeat(36)
  const playwright = 'ab3D'.repeat(10) + 'aZ1'
  const refs = { header: '${CONTEXT7_API_KEY}', PLAYWRIGHT_MCP_EXTENSION_TOKEN: '${TOKEN}' }
  const path = join(cwd, 'mcp.json')
  writeFileSync(path, JSON.stringify(refs, null, 2))
  git('add', 'mcp.json')
  const clean = scan('--staged')
  assert.equal(clean.status, 0, clean.stderr)

  writeFileSync(
    path,
    JSON.stringify({ header: context, PLAYWRIGHT_MCP_EXTENSION_TOKEN: playwright }, null, 2)
  )
  git('add', 'mcp.json')
  writeFileSync(path, JSON.stringify(refs))
  const staged = scan('--staged')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'synthetic credentials'
  )
  const changed = scan('--changed', base)
  for (const result of [changed, staged]) {
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /mcp\.json:2 \(context7-api-key\)/)
    assert.match(result.stderr, /mcp\.json:3 \(playwright-mcp-extension-token\)/)
    for (const value of [context, playwright])
      assert.ok(!(result.stdout + result.stderr).includes(value))
  }
})
