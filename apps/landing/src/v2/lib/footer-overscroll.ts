export type OverscrollPhase = 'idle' | 'charging' | 'bloomed'

export type OverscrollState = {
  readonly phase: OverscrollPhase
  readonly rawPull: number
  readonly charge: number
  readonly bloomCount: number
}

export const OVERSCROLL_FULL_PULL_PX = 340

const UPWARD_RELEASE_MULTIPLIER = 1.4
const BLOOM_HOLD_CHARGE = 0.85
const CHARGING_DECAY_PX_PER_MS = 0.24

export const INITIAL_OVERSCROLL_STATE: OverscrollState = {
  phase: 'idle',
  rawPull: 0,
  charge: 0,
  bloomCount: 0
}

export function computeCharge(rawPull: number): number {
  if (!Number.isFinite(rawPull) || rawPull <= 0) return 0
  if (rawPull >= OVERSCROLL_FULL_PULL_PX) return 1
  const normalized = rawPull / OVERSCROLL_FULL_PULL_PX
  return 1 - (1 - normalized) ** 1.8
}

export function applyOverscrollDelta(
  state: OverscrollState,
  deltaY: number,
  isAtBottom: boolean
): OverscrollState {
  if (!Number.isFinite(deltaY) || deltaY === 0) return state

  if (deltaY > 0) {
    if (!isAtBottom) return state
    const nextRawPull = Math.min(OVERSCROLL_FULL_PULL_PX, state.rawPull + deltaY)
    const nextCharge = computeCharge(nextRawPull)
    const isBloomed = nextCharge >= 1
    const nextPhase: OverscrollPhase = isBloomed ? 'bloomed' : 'charging'
    const bloomCount =
      isBloomed && state.phase !== 'bloomed' ? state.bloomCount + 1 : state.bloomCount

    if (
      nextPhase === state.phase &&
      nextRawPull === state.rawPull &&
      nextCharge === state.charge &&
      bloomCount === state.bloomCount
    ) {
      return state
    }

    return {
      phase: nextPhase,
      rawPull: nextRawPull,
      charge: nextCharge,
      bloomCount
    }
  }

  if (state.rawPull <= 0) return state

  const nextRawPull = Math.max(0, state.rawPull - Math.abs(deltaY) * UPWARD_RELEASE_MULTIPLIER)
  if (nextRawPull === 0) {
    return {
      phase: 'idle',
      rawPull: 0,
      charge: 0,
      bloomCount: state.bloomCount
    }
  }

  const nextCharge = computeCharge(nextRawPull)
  const nextPhase: OverscrollPhase =
    state.phase === 'bloomed' && nextCharge >= BLOOM_HOLD_CHARGE ? 'bloomed' : 'charging'

  return {
    phase: nextPhase,
    rawPull: nextRawPull,
    charge: nextCharge,
    bloomCount: state.bloomCount
  }
}

export function tickOverscrollDecay(state: OverscrollState, dtMs: number): OverscrollState {
  if (state.phase !== 'charging' || !Number.isFinite(dtMs) || dtMs <= 0) return state

  const nextRawPull = Math.max(0, state.rawPull - dtMs * CHARGING_DECAY_PX_PER_MS)
  if (nextRawPull === 0) {
    return {
      phase: 'idle',
      rawPull: 0,
      charge: 0,
      bloomCount: state.bloomCount
    }
  }

  return {
    phase: 'charging',
    rawPull: nextRawPull,
    charge: computeCharge(nextRawPull),
    bloomCount: state.bloomCount
  }
}

export function toggleOverscrollBloom(state: OverscrollState): OverscrollState {
  if (state.phase === 'bloomed') {
    return {
      phase: 'idle',
      rawPull: 0,
      charge: 0,
      bloomCount: state.bloomCount
    }
  }

  return {
    phase: 'bloomed',
    rawPull: OVERSCROLL_FULL_PULL_PX,
    charge: 1,
    bloomCount: state.bloomCount + 1
  }
}

export function resetOverscroll(state: OverscrollState): OverscrollState {
  if (state.phase === 'idle' && state.rawPull === 0 && state.charge === 0) {
    return state
  }

  return {
    phase: 'idle',
    rawPull: 0,
    charge: 0,
    bloomCount: state.bloomCount
  }
}
