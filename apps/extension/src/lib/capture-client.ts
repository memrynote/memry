import type { ArticleCapture } from '@memry/article-extract'

const DEFAULT_PORT = 7849
const PROBE_RANGE = 8
const MAX_PROBE_CONCURRENCY = 8
export const PROBE_PORTS = Array.from({ length: PROBE_RANGE }, (_, i) => DEFAULT_PORT + i)
export const DEFAULT_NEGATIVE_CACHE_TTL_MS = 2_000

const CAPTURE_HEADER = 'X-Memry-Capture'

export function pingUrl(port: number): string {
  return `http://127.0.0.1:${port}/ping`
}
function claimUrl(port: number): string {
  return `http://127.0.0.1:${port}/pair/claim`
}
export function pairRequestUrl(port: number): string {
  return `http://127.0.0.1:${port}/pair/request`
}
function captureUrl(port: number): string {
  return `http://127.0.0.1:${port}/capture`
}
export function revokeUrl(port: number): string {
  return `http://127.0.0.1:${port}/pair/revoke`
}
function foldersUrl(port: number): string {
  return `http://127.0.0.1:${port}/folders`
}

export interface PingResponse {
  app: 'memry'
  version: string
  paired: boolean
  // Absent on desktops older than the capability flag: treat as none.
  capabilities: string[]
}

export function parsePing(data: unknown): PingResponse | null {
  if (!data || typeof data !== 'object') return null
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `object` narrowed by typeof; every field is re-checked below
  const d = data as Record<string, unknown>
  if (d.app !== 'memry' || typeof d.paired !== 'boolean') return null
  const capabilities = Array.isArray(d.capabilities)
    ? d.capabilities.filter((c): c is string => typeof c === 'string')
    : []
  // oxlint-disable-next-line typescript/no-base-to-string -- wire value of unknown shape; String() coercion is the tolerant existing behavior
  return { app: 'memry', version: String(d.version ?? ''), paired: d.paired, capabilities }
}

export interface FolderList {
  vaultId: string
  vaultName: string
  folders: string[]
}

// POST /folders (POST so Chrome attaches the Origin header). Null on any failure (closed vault, old desktop, bad shape): the
// popup then simply shows no picker and saves to the Inbox.
export async function getFolders(
  port: number,
  token: string,
  fetchFn: typeof fetch = fetch
): Promise<FolderList | null> {
  try {
    const res = await fetchFn(foldersUrl(port), { method: 'POST', headers: captureHeaders(token) })
    if (!res.ok) return null
    const d: Record<string, unknown> = await res.json()
    if (typeof d.vaultId !== 'string' || !d.vaultId) return null
    if (typeof d.vaultName !== 'string' || !Array.isArray(d.folders)) return null
    const folders = d.folders.filter((f): f is string => typeof f === 'string' && f.length > 0)
    return { vaultId: d.vaultId, vaultName: d.vaultName, folders }
  } catch {
    return null
  }
}

export interface ProbeResult {
  port: number
  ping: PingResponse
}

export interface PortCacheStore {
  get(): Promise<number | null>
  set(port: number | null): Promise<void>
}

export interface PortProberOptions {
  fetchFn?: typeof fetch
  ports?: readonly number[]
  getOverridePort?: () => Promise<number | null>
  cacheStore?: PortCacheStore
  negativeCacheTtlMs?: number
  now?: () => number
}

export interface PortProber {
  probe(opts?: { fresh?: boolean }): Promise<ProbeResult | null>
}

function isValidPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

async function probePort(
  port: number,
  fetchFn: typeof fetch,
  signal?: AbortSignal
): Promise<ProbeResult | null> {
  try {
    const res = await fetchFn(pingUrl(port), signal ? { method: 'GET', signal } : { method: 'GET' })
    if (!res.ok) return null
    const ping = parsePing(await res.json())
    return ping ? { port, ping } : null
  } catch {
    return null
  }
}

// Probe the loopback range in parallel with bounded concurrency. Returns the
// first live memry server in `ports` priority order (lowest port first for
// PROBE_PORTS), aborting lower-priority in-flight requests once a higher-
// priority server responds.
export async function probeServer(
  fetchFn: typeof fetch = fetch,
  ports: readonly number[] = PROBE_PORTS
): Promise<ProbeResult | null> {
  const uniquePorts = [...new Set(ports)]
  if (uniquePorts.length === 0) return null
  if (uniquePorts.length === 1) return probePort(uniquePorts[0], fetchFn)

  return new Promise<ProbeResult | null>((resolve) => {
    const count = uniquePorts.length
    const results: Array<ProbeResult | null | undefined> = Array.from({ length: count })
    const controllers: Array<AbortController | undefined> = Array.from({ length: count })
    let bestIndex = count
    let nextIndex = 0
    let cursor = 0
    let settled = false

    const abortAbove = (winnerIndex: number) => {
      for (let j = winnerIndex + 1; j < count; j++) {
        controllers[j]?.abort()
        controllers[j] = undefined
      }
    }

    const tryFinish = () => {
      if (settled) return
      while (nextIndex < count && results[nextIndex] !== undefined) {
        const result = results[nextIndex]
        if (result !== null && result !== undefined) {
          settled = true
          abortAbove(nextIndex)
          resolve(result)
          return
        }
        nextIndex++
      }
      if (nextIndex >= count) {
        settled = true
        resolve(null)
      }
    }

    const runWorker = async () => {
      for (;;) {
        if (settled) return
        const index = cursor
        if (index >= bestIndex || index >= count) return
        cursor++
        const controller = new AbortController()
        controllers[index] = controller
        const found = await probePort(uniquePorts[index], fetchFn, controller.signal)
        controllers[index] = undefined
        if (settled) return
        results[index] = found
        if (found !== null && index < bestIndex) {
          bestIndex = index
          abortAbove(index)
        }
        tryFinish()
      }
    }

    const workerCount = Math.min(MAX_PROBE_CONCURRENCY, count)
    for (let w = 0; w < workerCount; w++) {
      void runWorker()
    }
  })
}

// Stateful loopback prober: probes override and last known live port first,
// falls back to parallel range scan, coalesces concurrent probes, and briefly
// negative-caches app-closed unless `fresh` is requested (explicit save/retry).
export function createPortProber(options: PortProberOptions = {}): PortProber {
  const fetchFn = options.fetchFn ?? fetch
  const defaultPorts = options.ports ?? PROBE_PORTS
  const getOverridePort = options.getOverridePort
  const cacheStore = options.cacheStore
  const negativeCacheTtlMs = options.negativeCacheTtlMs ?? DEFAULT_NEGATIVE_CACHE_TTL_MS
  const now = options.now ?? (() => Date.now())

  let cachedPort: number | null = null
  let cacheHydrated = !cacheStore
  let negativeUntil = 0
  let negativeOverride: number | null = null
  let probeGeneration = 0
  let inFlight: Promise<ProbeResult | null> | null = null
  let inFlightOverride: number | null = null

  const readCachedPort = async (generation: number): Promise<number | null> => {
    if (cacheHydrated || !cacheStore) return cachedPort
    cacheHydrated = true
    try {
      const stored = await cacheStore.get()
      if (generation === probeGeneration && cachedPort === null && isValidPort(stored)) {
        cachedPort = stored
      }
    } catch {
      // Session storage is optional; keep in-memory cache.
    }
    return cachedPort
  }

  const persistCachedPort = async (port: number | null, generation: number): Promise<void> => {
    if (generation !== probeGeneration || cachedPort === port) return
    cachedPort = port
    if (!cacheStore) return
    try {
      await cacheStore.set(port)
    } catch {
      // Ignore storage errors so probing never fails on unavailable session storage.
    }
  }

  const recordHit = async (port: number, generation: number): Promise<void> => {
    if (generation !== probeGeneration) return
    negativeUntil = 0
    negativeOverride = null
    await persistCachedPort(port, generation)
  }

  const runProbe = async (
    override: number | null,
    candidates: number[],
    generation: number
  ): Promise<ProbeResult | null> => {
    const tried = new Set<number>()

    if (override !== null) {
      tried.add(override)
      const hit = await probePort(override, fetchFn)
      if (hit) {
        await recordHit(hit.port, generation)
        return hit
      }
    }

    const remembered = await readCachedPort(generation)
    if (remembered !== null && !tried.has(remembered) && candidates.includes(remembered)) {
      tried.add(remembered)
      const hit = await probePort(remembered, fetchFn)
      if (hit) {
        await recordHit(hit.port, generation)
        return hit
      }
    }

    const remaining = candidates.filter((port) => !tried.has(port))
    const found = await probeServer(fetchFn, remaining)
    if (found) {
      await recordHit(found.port, generation)
      return found
    }

    if (generation === probeGeneration) {
      negativeUntil = now() + negativeCacheTtlMs
      negativeOverride = override
      await persistCachedPort(null, generation)
    }
    return null
  }

  return {
    async probe(opts?: { fresh?: boolean }): Promise<ProbeResult | null> {
      const fresh = opts?.fresh ?? false
      const rawOverride = getOverridePort ? await getOverridePort() : null
      const override = isValidPort(rawOverride) ? rawOverride : null
      const candidates = [
        ...new Set(override !== null ? [override, ...defaultPorts] : defaultPorts)
      ]

      if (!fresh && negativeUntil > 0 && negativeOverride === override && now() < negativeUntil) {
        return null
      }

      if (!fresh && inFlight && inFlightOverride === override) {
        return inFlight
      }

      const generation = ++probeGeneration
      const task = runProbe(override, candidates, generation)
      inFlight = task
      inFlightOverride = override
      try {
        return await task
      } finally {
        if (inFlight === task) {
          inFlight = null
          inFlightOverride = null
        }
      }
    }
  }
}

export type ClaimResult = { ok: true; token: string } | { ok: false; error: 'pair-denied' }

// POST /pair/claim. The X-Memry-Capture header is required; Origin is attached
// by Chrome automatically. Null means "not yet" (window still closed, app
// unreachable), so a poller keeps going; pair-denied ends the poll.
export async function claimToken(
  port: number,
  fetchFn: typeof fetch = fetch
): Promise<ClaimResult | null> {
  try {
    const res = await fetchFn(claimUrl(port), {
      method: 'POST',
      headers: { [CAPTURE_HEADER]: '1' }
    })
    const data: { token?: unknown; error?: unknown } = await res.json().catch(() => ({}))
    if (!res.ok) return data.error === 'pair-denied' ? { ok: false, error: 'pair-denied' } : null
    return typeof data.token === 'string' ? { ok: true, token: data.token } : null
  } catch {
    return null
  }
}

// Ask the desktop app to pair this extension. 200 = origin already allowlisted (a
// pairing window was opened so we can re-claim the token); 202 = the desktop is
// showing an Allow/Deny dialog; error = unreachable/declined-shaped response.
export async function requestPair(
  port: number,
  fetchFn: typeof fetch = fetch
): Promise<'already-paired' | 'pending' | 'error'> {
  try {
    const res = await fetchFn(pairRequestUrl(port), {
      method: 'POST',
      headers: { [CAPTURE_HEADER]: '1' }
    })
    if (res.status === 200) return 'already-paired'
    if (res.status === 202) return 'pending'
    return 'error'
  } catch {
    return 'error'
  }
}

export function captureHeaders(token: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    [CAPTURE_HEADER]: '1'
  }
}

export async function postRevoke(
  port: number,
  token: string,
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  try {
    const res = await fetchFn(revokeUrl(port), { method: 'POST', headers: captureHeaders(token) })
    return res.ok
  } catch {
    return false
  }
}

// Existing vault tags for autocomplete. Suggestions are optional, so any failure
// (app closed, vault closed, older desktop without /tags) yields an empty list.
export async function getTags(
  port: number,
  token: string,
  fetchFn: typeof fetch = fetch
): Promise<string[]> {
  try {
    // POST so Chrome attaches the Origin header the desktop allowlist checks.
    const res = await fetchFn(`http://127.0.0.1:${port}/tags`, {
      method: 'POST',
      headers: captureHeaders(token)
    })
    if (!res.ok) return []
    const data: { tags?: unknown } = await res.json()
    return Array.isArray(data.tags)
      ? data.tags.filter((t): t is string => typeof t === 'string')
      : []
  } catch {
    return []
  }
}

export async function postCapture(
  port: number,
  token: string,
  capture: ArticleCapture,
  fetchFn: typeof fetch = fetch
): Promise<{ ok: true; itemId: string; filedTo: string | null } | { ok: false; error: string }> {
  try {
    const res = await fetchFn(captureUrl(port), {
      method: 'POST',
      headers: captureHeaders(token),
      body: JSON.stringify(capture)
    })
    if (res.ok) {
      const data: { itemId?: unknown; filedTo?: unknown } = await res.json()
      const filedTo = typeof data.filedTo === 'string' && data.filedTo ? data.filedTo : null
      // oxlint-disable-next-line typescript/no-base-to-string -- wire value of unknown shape; String() coercion is the tolerant existing behavior
      return { ok: true, itemId: String(data.itemId ?? ''), filedTo }
    }
    const data: { error?: unknown } = await res.json().catch(() => ({}))
    return { ok: false, error: typeof data.error === 'string' ? data.error : `http-${res.status}` }
  } catch {
    return { ok: false, error: 'network' }
  }
}

// Call `attempt` until it returns a non-null value or the deadline passes.
export async function pollUntil<T>(
  attempt: () => Promise<T | null>,
  opts: {
    intervalMs: number
    timeoutMs: number
    sleep?: (ms: number) => Promise<void>
    now?: () => number
  }
): Promise<T | null> {
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  const now = opts.now ?? (() => Date.now())
  const deadline = now() + opts.timeoutMs
  for (;;) {
    const result = await attempt()
    if (result !== null) return result
    if (now() >= deadline) return null
    await sleep(opts.intervalMs)
  }
}
