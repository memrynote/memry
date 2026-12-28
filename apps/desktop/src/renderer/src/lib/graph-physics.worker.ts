import {
  DEFAULT_PHYSICS_SETTINGS,
  SETTLE_TICK_LIMIT,
  SoaPhysicsKernel,
  type PhysicsSettleRequest,
  type PhysicsSettleResponse,
  type ResolvedPhysicsSettings
} from './graph-physics-kernel'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isFloat64ArrayWithLength(
  value: unknown,
  minLength: number
): value is Float64Array<ArrayBuffer> {
  return value instanceof Float64Array && value.length >= minLength
}

function isInt32ArrayWithLength(value: unknown, length: number): value is Int32Array<ArrayBuffer> {
  return value instanceof Int32Array && value.length === length
}

function parseSettings(raw: unknown): ResolvedPhysicsSettings | null {
  if (!isRecord(raw)) return null
  return {
    linkDistance: isFiniteNumber(raw.linkDistance)
      ? raw.linkDistance
      : DEFAULT_PHYSICS_SETTINGS.linkDistance,
    chargeStrength: isFiniteNumber(raw.chargeStrength)
      ? raw.chargeStrength
      : DEFAULT_PHYSICS_SETTINGS.chargeStrength,
    centeringStrength: isFiniteNumber(raw.centeringStrength)
      ? raw.centeringStrength
      : DEFAULT_PHYSICS_SETTINGS.centeringStrength,
    alphaDecay: isFiniteNumber(raw.alphaDecay)
      ? raw.alphaDecay
      : DEFAULT_PHYSICS_SETTINGS.alphaDecay,
    velocityDecay: isFiniteNumber(raw.velocityDecay)
      ? raw.velocityDecay
      : DEFAULT_PHYSICS_SETTINGS.velocityDecay,
    collidePadding: isFiniteNumber(raw.collidePadding)
      ? raw.collidePadding
      : DEFAULT_PHYSICS_SETTINGS.collidePadding,
    initialAlpha: isFiniteNumber(raw.initialAlpha)
      ? raw.initialAlpha
      : DEFAULT_PHYSICS_SETTINGS.initialAlpha
  }
}

function parseSettleRequest(raw: unknown): PhysicsSettleRequest | null {
  if (!isRecord(raw)) return null

  const requestId = raw.requestId
  const nodeCount = raw.nodeCount
  const alpha = raw.alpha
  const alphaTarget = raw.alphaTarget
  const tickLimit = raw.tickLimit

  if (
    !isFiniteNumber(requestId) ||
    !isFiniteNumber(nodeCount) ||
    !Number.isInteger(nodeCount) ||
    nodeCount < 0 ||
    !isFiniteNumber(alpha) ||
    !isFiniteNumber(alphaTarget) ||
    !isFiniteNumber(tickLimit)
  ) {
    return null
  }

  const settings = parseSettings(raw.settings)
  if (!settings) return null

  const { x, y, vx, vy, fx, fy, radius, linkSource, linkTarget, linkStrength, linkBias } = raw
  if (
    !isFloat64ArrayWithLength(x, nodeCount) ||
    !isFloat64ArrayWithLength(y, nodeCount) ||
    !isFloat64ArrayWithLength(vx, nodeCount) ||
    !isFloat64ArrayWithLength(vy, nodeCount) ||
    !isFloat64ArrayWithLength(fx, nodeCount) ||
    !isFloat64ArrayWithLength(fy, nodeCount) ||
    !isFloat64ArrayWithLength(radius, nodeCount) ||
    !(linkSource instanceof Int32Array)
  ) {
    return null
  }

  const linkCount = linkSource.length
  if (
    !isInt32ArrayWithLength(linkTarget, linkCount) ||
    !isFloat64ArrayWithLength(linkStrength, linkCount) ||
    !isFloat64ArrayWithLength(linkBias, linkCount)
  ) {
    return null
  }

  // Validate link endpoint indices once at the worker boundary.
  const validatedSource = new Int32Array(linkCount)
  const validatedTarget = new Int32Array(linkCount)
  for (let i = 0; i < linkCount; i++) {
    const s = linkSource[i] | 0
    const t = linkTarget[i] | 0
    if (s < 0 || s >= nodeCount || t < 0 || t >= nodeCount) return null
    validatedSource[i] = s
    validatedTarget[i] = t
  }

  return {
    requestId,
    nodeCount,
    x,
    y,
    vx,
    vy,
    fx,
    fy,
    radius,
    linkSource: validatedSource,
    linkTarget: validatedTarget,
    linkStrength,
    linkBias,
    alpha,
    alphaTarget,
    settings,
    tickLimit: Math.max(0, Math.min(Math.trunc(tickLimit), SETTLE_TICK_LIMIT))
  }
}

globalThis.addEventListener('message', (event: MessageEvent<unknown>) => {
  // DedicatedWorkerGlobalScope sets event.origin to "" for same-origin messages.
  if (event.origin !== '' && event.origin !== globalThis.location.origin) return

  const request = parseSettleRequest(event.data)
  if (!request) return

  const kernel = SoaPhysicsKernel.fromSettleRequest(request)
  const ticks = kernel.settle(request.tickLimit)

  const response: PhysicsSettleResponse = {
    requestId: request.requestId,
    x: kernel.x,
    y: kernel.y,
    vx: kernel.vx,
    vy: kernel.vy,
    alpha: kernel.alpha,
    ticks
  }

  globalThis.postMessage(response, {
    transfer: [response.x.buffer, response.y.buffer, response.vx.buffer, response.vy.buffer]
  })
})
