import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { workerBuild, workerFeatures } from './dev-worker.mjs'

describe('workerFeatures', () => {
  it('builds the whole worker, transcription included, where ONNX Runtime links and cmake runs', () => {
    const native = ['--features', 'native']
    assert.deepEqual(
      workerFeatures({ platform: 'darwin', arch: 'arm64', env: {}, cmake: true }),
      native
    )
    assert.deepEqual(
      workerFeatures({
        platform: 'linux',
        arch: 'x64',
        env: { ORT_LIB_LOCATION: '/ort' },
        cmake: true
      }),
      native
    )
  })

  it('includes transcription on Windows ARM64 without an extra compiler', () => {
    const host = {
      platform: 'win32',
      arch: 'arm64',
      env: { ORT_LIB_LOCATION: 'C:/ort' },
      cmake: true
    }
    assert.deepEqual(workerFeatures(host), ['--features', 'native'])
  })

  it('leaves the embedding model and transcription out without ORT_LIB_LOCATION', () => {
    for (const [platform, arch] of [
      ['linux', 'x64'],
      ['win32', 'x64'],
      ['darwin', 'x64']
    ]) {
      assert.deepEqual(workerFeatures({ platform, arch, env: {}, cmake: true }), [
        '--no-default-features',
        '--features',
        'pdf,ocr'
      ])
    }
  })

  it('keeps transcription without cmake when ORT is available', () => {
    assert.deepEqual(workerFeatures({ platform: 'darwin', arch: 'arm64', env: {}, cmake: false }), [
      '--no-default-features',
      '--features',
      'pdf,embed,transcribe'
    ])
    assert.deepEqual(workerFeatures({ platform: 'win32', arch: 'x64', env: {}, cmake: false }), [
      '--no-default-features',
      '--features',
      'pdf'
    ])
  })
})

describe('workerBuild', () => {
  it('runs cargo from crates/ (the workspace root) where repo-root .cargo/config.toml applies', () => {
    const crates = resolve(fileURLToPath(new URL('../../../crates', import.meta.url)))
    const build = workerBuild(['--features', 'native'])
    assert.equal(build.cwd, crates)
    assert.deepEqual(build.args, [
      'build',
      '-p',
      'memry-ml-worker',
      '--bin',
      'memry-ml-worker',
      '--features',
      'native'
    ])
  })

  it('uses the bootstrap profile only when MEMRY_BOOTSTRAP_BENCH=1', () => {
    const normal = workerBuild(['--features', 'native'], { MEMRY_BOOTSTRAP_BENCH: '0' })
    assert.equal(normal.args.includes('--profile'), false)
    const bench = workerBuild(['--features', 'native'], { MEMRY_BOOTSTRAP_BENCH: '1' })
    assert.deepEqual(bench.args.slice(-2), ['--profile', 'bootstrap'])
  })
})
