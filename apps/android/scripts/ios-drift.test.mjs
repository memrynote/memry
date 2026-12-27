import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

const scriptPath = new URL('./ios-drift.mjs', import.meta.url).pathname

function createGitFixture() {
  const root = mkdtempSync(join(tmpdir(), 'android-ios-drift-'))
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })

  const git = (...args) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()

  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@memrynote.local')
  git('config', 'user.name', 'Memry Fixture')

  const writeRel = (relPath, body) => {
    const full = join(repo, relPath)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body, 'utf8')
  }

  const removeRel = (relPath) => {
    git('rm', '-q', relPath)
  }

  const moveRel = (fromRel, toRel) => {
    mkdirSync(dirname(join(repo, toRel)), { recursive: true })
    git('mv', fromRel, toRel)
  }

  const commit = (message) => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }

  const runDrift = (args, cwd = repo) =>
    spawnSync(process.execPath, [scriptPath, ...args], {
      cwd,
      encoding: 'utf8'
    })

  return { root, repo, git, writeRel, removeRel, moveRel, commit, runDrift }
}

function withFixture(fn) {
  const fx = createGitFixture()
  try {
    return fn(fx)
  } finally {
    rmSync(fx.root, { recursive: true, force: true })
  }
}

describe('android:ios-drift CLI', () => {
  it('captures squash, mixed watched/unwatched files, deletions, sync-protocol doc, and ignores root docs', () =>
    withFixture((fx) => {
      fx.writeRel('apps/ios/Memry/Features/Auth/SignInScreen.swift', 'struct SignInScreen {}\n')
      fx.writeRel('apps/ios/Memry/Features/Auth/LegacyBanner.swift', 'struct LegacyBanner {}\n')
      fx.writeRel('crates/memry-core/src/api/auth.rs', 'pub fn auth() {}\n')
      fx.writeRel('packages/contracts/src/auth-api.ts', 'export const v = 1\n')
      fx.writeRel('packages/swift/MemryCore/memry_core.swift', '// swift v1\n')
      fx.writeRel('packages/kotlin/MemryCore/memry_core.kt', '// kotlin v1\n')
      fx.writeRel('packages/i18n/src/locales/en/settings.json', '{"lang":"en"}\n')
      fx.writeRel('apps/sync-server/src/routes/auth.ts', 'export const route = 1\n')
      fx.writeRel('apps/docs/src/architecture/sync-protocol.md', '# Sync Protocol\n')
      fx.writeRel('docs/protocol/legacy.md', '# Old Root Docs\n')
      const baseSha = fx.commit('chore: base snapshot')

      fx.writeRel(
        'apps/ios/Memry/Features/Auth/SignInScreen.swift',
        'struct SignInScreen { let v = 2 }\n'
      )
      fx.removeRel('apps/ios/Memry/Features/Auth/LegacyBanner.swift')
      fx.writeRel('crates/memry-core/src/api/auth.rs', 'pub fn auth() { /* v2 */ }\n')
      fx.writeRel('packages/contracts/src/auth-api.ts', 'export const v = 2\n')
      fx.writeRel('packages/swift/MemryCore/memry_core.swift', '// swift v2\n')
      fx.writeRel('packages/kotlin/MemryCore/memry_core.kt', '// kotlin v2\n')
      fx.writeRel('packages/i18n/src/locales/en/settings.json', '{"lang":"en","v":2}\n')
      fx.writeRel('apps/sync-server/src/routes/auth.ts', 'export const route = 2\n')
      fx.writeRel('apps/docs/src/architecture/sync-protocol.md', '# Sync Protocol\nUpdated\n')
      fx.writeRel('apps/desktop/src/unrelated.ts', 'export const desktopOnly = true\n')
      const squashSha = fx.commit('feat(auth): update sign-in flow across stack (#5001)')

      fx.writeRel('docs/protocol/legacy.md', '# Modified Root Docs Only\n')
      const targetSha = fx.commit('docs: touch ignored root docs path')

      const outFile = join(fx.root, 'out', 'drift.md')
      const res = fx.runDrift([
        '--',
        '--base',
        baseSha.slice(0, 10),
        '--target',
        targetSha.slice(0, 10),
        '--out',
        outFile
      ])
      assert.equal(res.status, 0, res.stderr)

      const content = readFileSync(outFile, 'utf8')
      assert.match(content, new RegExp(`Base: \`${baseSha}\``))
      assert.match(content, new RegExp(`Target: \`${targetSha}\``))
      assert.match(content, new RegExp(`Full SHA: \`${squashSha}\``))
      assert.match(content, /flags: mixed, deletions/)
      assert.match(content, /\+1 unwatched files/)
      assert.match(content, /D `apps\/ios\/Memry\/Features\/Auth\/LegacyBanner\.swift`/)
      assert.match(content, /M `apps\/docs\/src\/architecture\/sync-protocol\.md`/)
      assert.match(content, /M `packages\/i18n\/src\/locales\/en\/settings\.json`/)
      assert.match(content, /M `apps\/sync-server\/src\/routes\/auth\.ts`/)
      assert.doesNotMatch(content, /docs\/protocol\/legacy\.md/)
      assert.doesNotMatch(content, /touch ignored root docs path/)

      const outFileSecond = join(fx.root, 'out', 'drift-second.md')
      const resSecond = fx.runDrift([
        '--base',
        baseSha.slice(0, 10),
        '--target',
        targetSha.slice(0, 10),
        '--out',
        outFileSecond
      ])
      assert.equal(resSecond.status, 0, resSecond.stderr)
      assert.equal(readFileSync(outFileSecond, 'utf8'), content)
    }))

  it('inspects merge net diff and branch commits for a compact change behind an iPad title', () =>
    withFixture((fx) => {
      fx.writeRel('apps/ios/Memry/Features/Notes/NotesSplit.swift', 'struct NotesSplit {}\n')
      fx.writeRel('apps/ios/Memry/Features/Auth/RecoveryGate.swift', 'struct RecoveryGate {}\n')
      const baseSha = fx.commit('chore: base')

      fx.git('checkout', '-q', '-b', 'feat/ipad-notes-layout')
      fx.writeRel(
        'apps/ios/Memry/Features/Notes/NotesSplit.swift',
        'struct NotesSplit { let cols = 2 }\n'
      )
      const ipadCommit = fx.commit('feat(ios): iPad notes split column sizing')

      fx.writeRel(
        'apps/ios/Memry/Features/Auth/RecoveryGate.swift',
        'struct RecoveryGate { let deferUntilPaid = true }\n'
      )
      fx.writeRel('apps/sync-server/src/routes/auth.ts', 'export const paidGate = true\n')
      const hiddenCompactCommit = fx.commit(
        'feat(ios,sync-server): defer recovery setup to paid activation (#7950)'
      )

      fx.git('checkout', '-q', 'main')
      fx.writeRel('README.md', 'main moved forward\n')
      fx.commit('docs: main readme')

      fx.git(
        'merge',
        '--no-ff',
        '-m',
        'Merge pull request #7979 from memrynote/feat/ipad-notes-layout',
        'feat/ipad-notes-layout'
      )
      const mergeSha = fx.git('rev-parse', 'HEAD')

      const outFile = join(fx.root, 'merge-drift.md')
      const res = fx.runDrift(['--base', baseSha, '--target', mergeSha, '--out', outFile])
      assert.equal(res.status, 0, res.stderr)

      const content = readFileSync(outFile, 'utf8')
      assert.match(content, new RegExp(`\`${mergeSha.slice(0, 10)}\` \\(merge\\)`))
      assert.match(content, /ipad-title-non-ipad-paths/)
      assert.match(content, new RegExp(`\`${ipadCommit.slice(0, 10)}\``))
      assert.match(content, new RegExp(`\`${hiddenCompactCommit.slice(0, 10)}\``))
      assert.match(content, /defer recovery setup to paid activation \(#7950\)/)
      assert.match(content, /M `apps\/ios\/Memry\/Features\/Auth\/RecoveryGate\.swift`/)
      assert.match(content, /A `apps\/sync-server\/src\/routes\/auth\.ts`/)
    }))

  it('tracks renames inside and across watched paths', () =>
    withFixture((fx) => {
      const swiftBody = Array.from(
        { length: 20 },
        (_, i) => `let rowLine${i} = "compact-note-row-${i}"`
      ).join('\n')
      const localeBody = Array.from(
        { length: 20 },
        (_, i) => `"key_${i}": "locale-value-${i}"`
      ).join(',\n')
      fx.writeRel('apps/ios/Memry/Features/Notes/OldNotesRow.swift', `${swiftBody}\n`)
      fx.writeRel('apps/desktop/shared-locale-draft.json', `{\n${localeBody}\n}\n`)
      const baseSha = fx.commit('chore: base')

      fx.moveRel(
        'apps/ios/Memry/Features/Notes/OldNotesRow.swift',
        'apps/ios/Memry/Features/Notes/DetailedNotesRow.swift'
      )
      fx.moveRel('apps/desktop/shared-locale-draft.json', 'packages/i18n/src/locales/en/notes.json')
      const targetSha = fx.commit('refactor(ios,i18n): rename note row and promote locale file')

      const outFile = join(fx.root, 'rename.md')
      const res = fx.runDrift(['--base', baseSha, '--target', targetSha, '--out', outFile])
      assert.equal(res.status, 0, res.stderr)

      const content = readFileSync(outFile, 'utf8')
      assert.match(content, /renames/)
      assert.match(
        content,
        /R\d+ `apps\/ios\/Memry\/Features\/Notes\/OldNotesRow\.swift` -> `apps\/ios\/Memry\/Features\/Notes\/DetailedNotesRow\.swift`/
      )
      assert.match(
        content,
        /R\d+ `apps\/desktop\/shared-locale-draft\.json` -> `packages\/i18n\/src\/locales\/en\/notes\.json`/
      )
    }))

  it('handles an unchanged range cleanly and deterministically', () =>
    withFixture((fx) => {
      fx.writeRel('apps/ios/Memry/App/MemryApp.swift', 'struct MemryApp {}\n')
      const sha = fx.commit('chore: base')

      const outFile = join(fx.root, 'unchanged.md')
      const res = fx.runDrift(['--base', sha, '--target', sha, '--out', outFile])
      assert.equal(res.status, 0, res.stderr)

      const content = readFileSync(outFile, 'utf8')
      assert.match(
        content,
        /First-parent commits scanned: 0 \(0 matching watched areas, 0 merges\)/
      )
      assert.match(content, /Net watched files changed: 0/)
      assert.match(content, /No watched changes in range\./)
    }))

  it('fails on reversed ancestry range and on shallow or missing history', () =>
    withFixture((fx) => {
      fx.writeRel('apps/ios/Memry/App/MemryApp.swift', 'struct MemryApp {}\n')
      const baseSha = fx.commit('chore: first')
      fx.writeRel('apps/ios/Memry/App/MemryApp.swift', 'struct MemryApp { let v = 2 }\n')
      const targetSha = fx.commit('feat(ios): second')

      const reversed = fx.runDrift([
        '--base',
        targetSha,
        '--target',
        baseSha,
        '--out',
        join(fx.root, 'reversed.md')
      ])
      assert.notEqual(reversed.status, 0)
      assert.match(reversed.stderr, /Invalid ancestry range/i)

      const missingRef = fx.runDrift([
        '--base',
        'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        '--target',
        targetSha,
        '--out',
        join(fx.root, 'missing.md')
      ])
      assert.notEqual(missingRef.status, 0)
      assert.match(missingRef.stderr, /missing history|not found/i)

      const shallowDir = join(fx.root, 'shallow-clone')
      execFileSync('git', ['clone', '-q', '--depth=1', `file://${fx.repo}`, shallowDir], {
        encoding: 'utf8',
        stdio: 'pipe'
      })
      const shallowRes = fx.runDrift(
        ['--base', targetSha, '--target', targetSha, '--out', join(fx.root, 'shallow.md')],
        shallowDir
      )
      assert.notEqual(shallowRes.status, 0)
      assert.match(shallowRes.stderr, /shallow/i)
    }))
})
