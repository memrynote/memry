import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  applyOverscrollDelta,
  computeCharge,
  INITIAL_OVERSCROLL_STATE,
  OVERSCROLL_FULL_PULL_PX,
  resetOverscroll,
  tickOverscrollDecay,
  toggleOverscrollBloom
} from './footer-overscroll.ts'

describe('footer overscroll state machine', () => {
  it('computes a monotonic charge curve from 0 to 1', () => {
    assert.equal(computeCharge(-10), 0)
    assert.equal(computeCharge(0), 0)
    assert.equal(computeCharge(OVERSCROLL_FULL_PULL_PX), 1)
    assert.equal(computeCharge(OVERSCROLL_FULL_PULL_PX * 2), 1)

    const quarter = computeCharge(OVERSCROLL_FULL_PULL_PX * 0.25)
    const half = computeCharge(OVERSCROLL_FULL_PULL_PX * 0.5)
    const threeQuarter = computeCharge(OVERSCROLL_FULL_PULL_PX * 0.75)

    assert.ok(quarter > 0 && quarter < half)
    assert.ok(half < threeQuarter && threeQuarter < 1)
  })

  it('ignores downward wheel deltas when not at the bottom of the page', () => {
    const next = applyOverscrollDelta(INITIAL_OVERSCROLL_STATE, 120, false)
    assert.equal(next, INITIAL_OVERSCROLL_STATE)
  })

  it('transitions idle -> charging -> bloomed and increments bloomCount only on edge', () => {
    const charging = applyOverscrollDelta(INITIAL_OVERSCROLL_STATE, 120, true)
    assert.equal(charging.phase, 'charging')
    assert.equal(charging.rawPull, 120)
    assert.equal(charging.bloomCount, 0)
    assert.ok(charging.charge > 0 && charging.charge < 1)

    const bloomed = applyOverscrollDelta(charging, 260, true)
    assert.equal(bloomed.phase, 'bloomed')
    assert.equal(bloomed.rawPull, OVERSCROLL_FULL_PULL_PX)
    assert.equal(bloomed.charge, 1)
    assert.equal(bloomed.bloomCount, 1)

    const stillBloomed = applyOverscrollDelta(bloomed, 120, true)
    assert.equal(stillBloomed, bloomed)
    assert.equal(stillBloomed.bloomCount, 1)
  })

  it('folds back on upward scroll with hysteresis above 0.85 charge', () => {
    const bloomed = applyOverscrollDelta(INITIAL_OVERSCROLL_STATE, OVERSCROLL_FULL_PULL_PX, true)

    // Small upward nudge keeps bloomed while charge >= 0.85
    const nudged = applyOverscrollDelta(bloomed, -30, true)
    assert.equal(nudged.phase, 'bloomed')
    assert.ok(nudged.charge >= 0.85)

    // Stronger upward scroll drops from bloomed back to charging
    const unbloomed = applyOverscrollDelta(nudged, -120, true)
    assert.equal(unbloomed.phase, 'charging')
    assert.ok(unbloomed.charge < 0.85 && unbloomed.charge > 0)

    // Continued upward scroll returns cleanly to idle while preserving bloomCount
    const folded = applyOverscrollDelta(unbloomed, -200, false)
    assert.equal(folded.phase, 'idle')
    assert.equal(folded.rawPull, 0)
    assert.equal(folded.charge, 0)
    assert.equal(folded.bloomCount, 1)
  })

  it('decays only while charging and never decays when bloomed or idle', () => {
    assert.equal(tickOverscrollDecay(INITIAL_OVERSCROLL_STATE, 500), INITIAL_OVERSCROLL_STATE)

    const bloomed = toggleOverscrollBloom(INITIAL_OVERSCROLL_STATE)
    assert.equal(tickOverscrollDecay(bloomed, 1000), bloomed)

    const charging = applyOverscrollDelta(INITIAL_OVERSCROLL_STATE, 100, true)
    const decayed = tickOverscrollDecay(charging, 100)
    assert.equal(decayed.phase, 'charging')
    assert.ok(decayed.rawPull < charging.rawPull && decayed.rawPull > 0)

    const fullyDecayed = tickOverscrollDecay(decayed, 2000)
    assert.equal(fullyDecayed.phase, 'idle')
    assert.equal(fullyDecayed.rawPull, 0)
    assert.equal(fullyDecayed.charge, 0)
  })

  it('toggles bloom for accessible click/keyboard interaction and resets cleanly', () => {
    const bloomed = toggleOverscrollBloom(INITIAL_OVERSCROLL_STATE)
    assert.equal(bloomed.phase, 'bloomed')
    assert.equal(bloomed.charge, 1)
    assert.equal(bloomed.rawPull, OVERSCROLL_FULL_PULL_PX)
    assert.equal(bloomed.bloomCount, 1)

    const folded = toggleOverscrollBloom(bloomed)
    assert.equal(folded.phase, 'idle')
    assert.equal(folded.charge, 0)
    assert.equal(folded.rawPull, 0)
    assert.equal(folded.bloomCount, 1)

    const secondBloom = toggleOverscrollBloom(folded)
    assert.equal(secondBloom.bloomCount, 2)

    const reset = resetOverscroll(secondBloom)
    assert.equal(reset.phase, 'idle')
    assert.equal(reset.charge, 0)
    assert.equal(reset.bloomCount, 2)
    assert.equal(resetOverscroll(reset), reset)
  })
})
