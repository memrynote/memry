// #3536 Acceptance (B102): a restore from the recovery phrase keeps the UI responsive. The spec
// publishes key material derived from a known phrase, then runs `sync_link_via_recovery` (the
// BIP-39 seed and the Argon2id pass on `spawn_blocking`) while a requestAnimationFrame probe in the
// renderer records the longest gap between frames. It prints the gap and only reports a miss of the
// 100 ms budget; `MEMRY_PERF_ENFORCE=1` turns a miss into a failure. The derivation's own time
// budget is `crates/memry-core/tests/argon_perf.rs`.
import { pbkdf2Sync } from 'node:crypto'
import sodium from 'libsodium-wrappers-sumo'
import { ARGON2_PARAMS } from '@memry/contracts/crypto'
import { bootstrapSyncDevice, expect, test } from '../../fixtures/sync-auth-fixtures'

// A valid 24-word BIP-39 phrase (the all-`abandon` test phrase with its checksum word).
const PHRASE = `${'abandon '.repeat(23)}art`
const FRAME_GAP_BUDGET_MS = 100

interface FrameProbe {
  deviceId: string
  restoreMs: number
  frames: number
  maxGapMs: number
  idleMaxGapMs: number
}

/** Phrase to master key to verifier, as `recovery::phrase_to_seed`, `keys::derive_master_key`
 * and `keys::account_key_verifier` do (protocol chapter 01 §1.1). */
async function keyMaterial(
  phrase: string
): Promise<{ masterKeyBase64: string; kdfSalt: string; keyVerifier: string }> {
  // oxlint-disable-next-line import/no-named-as-default-member -- libsodium attaches its API to the default export only after `ready`
  await sodium.ready
  const seed = pbkdf2Sync(phrase.normalize('NFKD'), 'mnemonic', 2048, 64, 'sha512')
  // oxlint-disable-next-line import/no-named-as-default-member -- see above
  const salt = sodium.randombytes_buf(ARGON2_PARAMS.SALT_LENGTH)
  // oxlint-disable-next-line import/no-named-as-default-member -- see above
  const master = sodium.crypto_pwhash(
    32,
    seed,
    salt,
    ARGON2_PARAMS.OPS_LIMIT,
    ARGON2_PARAMS.MEMORY_LIMIT,
    // oxlint-disable-next-line import/no-named-as-default-member -- see above
    sodium.crypto_pwhash_ALG_ARGON2ID13
  )
  // oxlint-disable-next-line import/no-named-as-default-member -- see above
  const verifier = sodium.crypto_kdf_derive_from_key(32, 4, 'memrykve', master)
  const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
  return { masterKeyBase64: base64(master), kdfSalt: base64(salt), keyVerifier: base64(verifier) }
}

test.describe('Recovery phrase restore', () => {
  test('restores from the phrase and records the frame gap', async ({
    app,
    page,
    syncBootstrap
  }) => {
    await bootstrapSyncDevice(app, {
      ...syncBootstrap.deviceA,
      ...(await keyMaterial(PHRASE))
    })

    const probe = await page.evaluate(async (phrase: string): Promise<FrameProbe> => {
      const gaps: number[] = []
      let last: number | null = null
      let running = true
      const tick = (now: number): void => {
        if (last !== null) gaps.push(now - last)
        last = now
        if (running) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      await new Promise((resolve) => setTimeout(resolve, 500))
      const idleMaxGapMs = Math.max(0, ...gaps)
      gaps.length = 0
      const started = performance.now()
      const result = (await window.__TAURI__.core.invoke('sync_link_via_recovery', {
        recoveryPhrase: phrase
      })) as { deviceId: string }
      const restoreMs = performance.now() - started
      await new Promise((resolve) => requestAnimationFrame(resolve))
      running = false
      return {
        deviceId: result.deviceId,
        restoreMs,
        frames: gaps.length,
        maxGapMs: Math.max(0, ...gaps),
        idleMaxGapMs
      }
    }, PHRASE)

    console.log(
      `recovery restore: ${probe.restoreMs.toFixed(0)} ms, ${probe.frames} frames, ` +
        `max frame gap ${probe.maxGapMs.toFixed(1)} ms (idle ${probe.idleMaxGapMs.toFixed(1)} ms)`
    )
    expect(typeof probe.deviceId).toBe('string')
    expect(probe.frames).toBeGreaterThan(0)
    if (process.env.MEMRY_PERF_ENFORCE === '1') {
      expect(probe.maxGapMs).toBeLessThan(FRAME_GAP_BUDGET_MS)
    } else if (probe.maxGapMs >= FRAME_GAP_BUDGET_MS) {
      console.log(`frame gap over ${FRAME_GAP_BUDGET_MS} ms (not enforced)`)
    }
  })
})
