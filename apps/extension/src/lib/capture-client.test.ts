import { describe, expect, test, vi } from 'vitest'
import type { ArticleCapture } from '@memry/article-extract'
import {
  PROBE_PORTS,
  captureHeaders,
  claimToken,
  createPortProber,
  getTags,
  getFolders,
  pairRequestUrl,
  parsePing,
  pingUrl,
  pollUntil,
  postCapture,
  postRevoke,
  probeServer,
  requestPair,
  revokeUrl,
  type PortCacheStore
} from './capture-client'

const draft: ArticleCapture = {
  url: 'https://example.com/p',
  mode: 'article',
  contentMarkdown: '# Hi',
  excerpt: 'Hi',
  extractionStatus: 'full',
  properties: { title: 'Hi', source: 'https://example.com/p', created: 'now' },
  tags: ['clippings']
}

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })

describe('probe range', () => {
  test('covers 7849..7856', () => {
    expect(PROBE_PORTS).toEqual([7849, 7850, 7851, 7852, 7853, 7854, 7855, 7856])
    expect(pingUrl(7849)).toBe('http://127.0.0.1:7849/ping')
  })
})

describe('parsePing', () => {
  test('accepts a memry ping', () => {
    expect(parsePing({ app: 'memry', version: '1.0.0', paired: true })?.paired).toBe(true)
  })
  test('reads capabilities, and treats an older desktop without them as none', () => {
    expect(
      parsePing({ app: 'memry', paired: true, capabilities: ['folders', 3] })?.capabilities
    ).toEqual(['folders'])
    expect(parsePing({ app: 'memry', paired: true })?.capabilities).toEqual([])
  })
  test('rejects a foreign server', () => {
    expect(parsePing({ app: 'other', paired: true })).toBeNull()
    expect(parsePing('nope')).toBeNull()
  })
})

describe('captureHeaders', () => {
  test('carries all three required signals', () => {
    const h = captureHeaders('abc')
    expect(h.Authorization).toBe('Bearer abc')
    expect(h['X-Memry-Capture']).toBe('1')
    expect(h['Content-Type']).toBe('application/json')
  })
})

describe('probeServer', () => {
  test('returns the first listening memry port', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === pingUrl(7849)) throw new Error('ECONNREFUSED')
      if (url === pingUrl(7850)) return ok({ app: 'memry', version: '1', paired: false })
      throw new Error('ECONNREFUSED')
    })
    const found = await probeServer(fetchFn as unknown as typeof fetch)
    expect(found?.port).toBe(7850)
    expect(found?.ping.paired).toBe(false)
  })
  test('returns null when nothing is listening', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    expect(await probeServer(fetchFn as unknown as typeof fetch)).toBeNull()
  })
})

describe('claimToken', () => {
  test('returns the token on 200 and null while the window is still closed', async () => {
    const good = vi.fn(async () => ok({ token: 't0ken', port: 7849 }))
    expect(await claimToken(7849, good as unknown as typeof fetch)).toEqual({
      ok: true,
      token: 't0ken'
    })
    const closed = vi.fn(
      async () => new Response(JSON.stringify({ error: 'pairing-window-closed' }), { status: 403 })
    )
    expect(await claimToken(7849, closed as unknown as typeof fetch)).toBeNull()
  })
  test('stops polling with pair-denied when the user declined in Memry', async () => {
    const denied = vi.fn(
      async () => new Response(JSON.stringify({ error: 'pair-denied' }), { status: 403 })
    )
    expect(await claimToken(7849, denied as unknown as typeof fetch)).toEqual({
      ok: false,
      error: 'pair-denied'
    })
  })
})

describe('postCapture', () => {
  test('maps 200 to itemId and the filed folder; an older desktop means Inbox', async () => {
    const older = vi.fn(async () => ok({ itemId: 'item-1' }))
    expect(await postCapture(7849, 't', draft, older as unknown as typeof fetch)).toEqual({
      ok: true,
      itemId: 'item-1',
      filedTo: null
    })
    const filed = vi.fn(async () => ok({ itemId: 'item-1', filedTo: 'Reading' }))
    expect(await postCapture(7849, 't', draft, filed as unknown as typeof fetch)).toMatchObject({
      filedTo: 'Reading'
    })
  })
  test('maps error status to error code', async () => {
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ error: 'invalid-capture' }), { status: 422 })
    )
    expect(await postCapture(7849, 't', draft, fetchFn as unknown as typeof fetch)).toEqual({
      ok: false,
      error: 'invalid-capture'
    })
  })
})

describe('getTags', () => {
  test('returns the string tags from /tags', async () => {
    const fetchFn = vi.fn(async () => ok({ tags: ['reading', 3, 'ai'] }))
    expect(await getTags(7849, 't', fetchFn as unknown as typeof fetch)).toEqual(['reading', 'ai'])
  })
  test('uses POST, since Chrome sends no Origin on an extension GET', async () => {
    const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      ok({ tags: [] })
    )
    await getTags(7849, 't', fetchFn as unknown as typeof fetch)
    expect(fetchFn.mock.calls[0][1]?.method).toBe('POST')
  })
  test('falls back to no suggestions on an older desktop, closed vault, or closed app', async () => {
    const notFound = vi.fn(async () => new Response('{}', { status: 404 }))
    const vaultClosed = vi.fn(async () => new Response('{}', { status: 503 }))
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    for (const fetchFn of [notFound, vaultClosed, down]) {
      expect(await getTags(7849, 't', fetchFn as unknown as typeof fetch)).toEqual([])
    }
  })
})

describe('requestPair', () => {
  test('maps 200 to already-paired, 202 to pending, else error', async () => {
    const paired = vi.fn(
      async () => new Response(JSON.stringify({ status: 'already-paired' }), { status: 200 })
    )
    expect(await requestPair(7849, paired as unknown as typeof fetch)).toBe('already-paired')
    const pending = vi.fn(
      async () => new Response(JSON.stringify({ status: 'pending' }), { status: 202 })
    )
    expect(await requestPair(7849, pending as unknown as typeof fetch)).toBe('pending')
    const denied = vi.fn(async () => new Response('{}', { status: 403 }))
    expect(await requestPair(7849, denied as unknown as typeof fetch)).toBe('error')
  })
  test('sends the X-Memry-Capture header', async () => {
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ status: 'pending' }), { status: 202 })
    )
    await requestPair(7849, fetchFn)
    expect(fetchFn).toHaveBeenCalledWith(
      pairRequestUrl(7849),
      expect.objectContaining({ method: 'POST' })
    )
    const opts = (fetchFn.mock.calls[0] as unknown[])[1] as RequestInit
    expect((opts.headers as Record<string, string>)['X-Memry-Capture']).toBe('1')
  })
  test('returns error on network failure', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('refused')
    })
    expect(await requestPair(7849, fetchFn as unknown as typeof fetch)).toBe('error')
  })
})

describe('pollUntil', () => {
  test('resolves on first non-null', async () => {
    let n = 0
    const r = await pollUntil(async () => (++n >= 3 ? 'done' : null), {
      intervalMs: 1,
      timeoutMs: 1000,
      sleep: async () => {}
    })
    expect(r).toBe('done')
  })
  test('returns null past the deadline', async () => {
    let t = 0
    const r = await pollUntil(async () => null, {
      intervalMs: 10,
      timeoutMs: 30,
      sleep: async () => {},
      now: () => (t += 20)
    })
    expect(r).toBeNull()
  })
})

const notOk = () => new Response('{}', { status: 500 })

describe('probeServer with an explicit port list', () => {
  test('returns the first live server in the supplied list', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes(':9001') ? ok({ app: 'memry', paired: true, version: '1' }) : notOk()
    ) as unknown as typeof fetch
    const found = await probeServer(fetchFn, [9000, 9001])
    expect(found?.port).toBe(9001)
  })

  test('breaks ties deterministically in favor of the lowest port even when a higher port responds faster', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === pingUrl(7854)) {
        return ok({ app: 'memry', paired: true, version: '1' })
      }
      if (url === pingUrl(7850)) {
        await new Promise((r) => setTimeout(r, 15))
        return ok({ app: 'memry', paired: true, version: '1' })
      }
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const found = await probeServer(fetchFn)
    expect(found?.port).toBe(7850)
  })

  test('aborts lower-priority in-flight requests once a higher-priority port responds', async () => {
    const signals = new Map<string, AbortSignal>()
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.signal) signals.set(url, init.signal)
      if (url === pingUrl(7849)) {
        return ok({ app: 'memry', paired: true, version: '1' })
      }
      return await new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    }) as unknown as typeof fetch

    const found = await probeServer(fetchFn)
    expect(found?.port).toBe(7849)
    for (const port of PROBE_PORTS.slice(1)) {
      expect(signals.get(pingUrl(port))?.aborted).toBe(true)
    }
  })

  test('deduplicates repeated ports while keeping priority order', async () => {
    const calls: string[] = []
    const fetchFn = vi.fn(async (url: string) => {
      calls.push(url)
      if (url === pingUrl(7851)) return ok({ app: 'memry', paired: true, version: '1' })
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const found = await probeServer(fetchFn, [7849, 7849, 7851, 7851])
    expect(found?.port).toBe(7851)
    expect(calls).toEqual([pingUrl(7849), pingUrl(7851)])
  })
})

describe('createPortProber', () => {
  function memoryStore(initial: number | null = null): PortCacheStore & { value: number | null } {
    const store = {
      value: initial,
      async get() {
        return store.value
      },
      async set(port: number | null) {
        store.value = port
      }
    }
    return store
  }

  test('caches the live fallback port and hits it in one fetch on subsequent probes', async () => {
    const requested: string[] = []
    const fetchFn = vi.fn(async (url: string) => {
      requested.push(url)
      if (url === pingUrl(7854)) return ok({ app: 'memry', paired: true, version: '1' })
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const store = memoryStore()
    const prober = createPortProber({ fetchFn, cacheStore: store })

    const first = await prober.probe()
    expect(first?.port).toBe(7854)
    expect(store.value).toBe(7854)

    requested.length = 0
    const second = await prober.probe()
    expect(second?.port).toBe(7854)
    expect(requested).toEqual([pingUrl(7854)])
  })

  test('hydrates the cached port from session storage across service worker restarts', async () => {
    const requested: string[] = []
    const fetchFn = vi.fn(async (url: string) => {
      requested.push(url)
      if (url === pingUrl(7855)) return ok({ app: 'memry', paired: true, version: '1' })
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const store = memoryStore(7855)
    const prober = createPortProber({ fetchFn, cacheStore: store })

    const found = await prober.probe()
    expect(found?.port).toBe(7855)
    expect(requested).toEqual([pingUrl(7855)])
  })

  test('fails over cleanly when desktop restarts and moves from port A to port B', async () => {
    let livePort: number | null = 7854
    const requested: string[] = []
    const fetchFn = vi.fn(async (url: string) => {
      requested.push(url)
      if (livePort !== null && url === pingUrl(livePort)) {
        return ok({ app: 'memry', paired: true, version: '1' })
      }
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const store = memoryStore()
    const prober = createPortProber({ fetchFn, cacheStore: store })

    expect((await prober.probe())?.port).toBe(7854)
    expect(store.value).toBe(7854)

    // Desktop restarts on a different port.
    livePort = 7851
    requested.length = 0
    expect((await prober.probe())?.port).toBe(7851)
    expect(store.value).toBe(7851)
    // Stale port 7854 is tried once first, then skipped in the remaining scan.
    expect(requested.filter((u) => u === pingUrl(7854))).toHaveLength(1)

    // Next probe hits the new cached port in a single fetch.
    requested.length = 0
    expect((await prober.probe())?.port).toBe(7851)
    expect(requested).toEqual([pingUrl(7851)])
  })

  test('coalesces concurrent probes into a single network round trip', async () => {
    const requested: string[] = []
    const fetchFn = vi.fn(async (url: string) => {
      requested.push(url)
      await new Promise((r) => setTimeout(r, 10))
      if (url === pingUrl(7852)) return ok({ app: 'memry', paired: true, version: '1' })
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const store = memoryStore(7852)
    const prober = createPortProber({ fetchFn, cacheStore: store })

    const [a, b, c] = await Promise.all([prober.probe(), prober.probe(), prober.probe()])
    expect(a?.port).toBe(7852)
    expect(b?.port).toBe(7852)
    expect(c?.port).toBe(7852)
    expect(requested).toEqual([pingUrl(7852)])
  })

  test('negative-caches app-closed briefly while allowing immediate retry on fresh probe', async () => {
    let livePort: number | null = null
    let currentTime = 1_000
    const requested: string[] = []
    const fetchFn = vi.fn(async (url: string) => {
      requested.push(url)
      if (livePort !== null && url === pingUrl(livePort)) {
        return ok({ app: 'memry', paired: true, version: '1' })
      }
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const store = memoryStore(7854)
    const prober = createPortProber({
      fetchFn,
      cacheStore: store,
      negativeCacheTtlMs: 2_000,
      now: () => currentTime
    })

    // App is closed: full scan fails, clears stale session cache.
    expect(await prober.probe()).toBeNull()
    expect(store.value).toBeNull()
    expect(requested).toHaveLength(PROBE_PORTS.length)

    // Rapid passive reopen within TTL hits negative cache with 0 fetches.
    requested.length = 0
    currentTime += 500
    expect(await prober.probe()).toBeNull()
    expect(requested).toHaveLength(0)

    // Desktop starts; explicit fresh probe (Save / Retry) bypasses negative cache immediately.
    livePort = 7849
    const found = await prober.probe({ fresh: true })
    expect(found?.port).toBe(7849)
    expect(store.value).toBe(7849)
  })

  test('expires negative cache after TTL and respects override port changes', async () => {
    let livePort: number | null = null
    let overridePort: number | null = null
    let currentTime = 5_000
    const requested: string[] = []
    const fetchFn = vi.fn(async (url: string) => {
      requested.push(url)
      if (livePort !== null && url === pingUrl(livePort)) {
        return ok({ app: 'memry', paired: true, version: '1' })
      }
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const store = memoryStore()
    const prober = createPortProber({
      fetchFn,
      cacheStore: store,
      getOverridePort: async () => overridePort,
      negativeCacheTtlMs: 2_000,
      now: () => currentTime
    })

    expect(await prober.probe()).toBeNull()

    // Changing override port bypasses previous negative cache and tries override first.
    overridePort = 9100
    livePort = 9100
    requested.length = 0
    expect((await prober.probe())?.port).toBe(9100)
    expect(requested).toEqual([pingUrl(9100)])

    // Clearing override ignores out-of-range cached port 9100 and scans PROBE_PORTS.
    overridePort = null
    livePort = 7850
    requested.length = 0
    expect((await prober.probe())?.port).toBe(7850)
    expect(requested).not.toContain(pingUrl(9100))

    // App closes, negative cache expires after TTL.
    livePort = null
    expect(await prober.probe()).toBeNull()
    currentTime += 2_001
    livePort = 7853
    expect((await prober.probe())?.port).toBe(7853)
  })

  test('fresh probe bypasses a stale non-fresh in-flight probe and ignores its late null settlement', async () => {
    let livePort: number | null = null
    let markStaleInFlight: () => void = () => {}
    const staleInFlight = new Promise<void>((resolve) => {
      markStaleInFlight = resolve
    })
    let releaseStaleProbe: () => void = () => {}
    const staleGate = new Promise<void>((resolve) => {
      releaseStaleProbe = resolve
    })
    let stalePendingCalls = 0
    const requested: string[] = []

    const fetchFn = vi.fn(async (url: string) => {
      requested.push(url)
      if (livePort !== null && url === pingUrl(livePort)) {
        return ok({ app: 'memry', paired: true, version: '1' })
      }
      // Hold port 7850 on the initial non-fresh scan after 7849 has already been
      // probed so it remains in flight while the user clicks Send (`fresh: true`).
      if (livePort === null && url === pingUrl(7850) && stalePendingCalls === 0) {
        stalePendingCalls++
        markStaleInFlight()
        await staleGate
      }
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const store = memoryStore()
    const prober = createPortProber({
      fetchFn,
      cacheStore: store,
      negativeCacheTtlMs: 2_000,
      now: () => 10_000
    })

    // Start a passive probe while desktop is closed and wait until it is mid-scan.
    const stalePromise = prober.probe()
    await staleInFlight

    // Desktop comes up on 7849; user explicitly saves (`fresh: true`).
    livePort = 7849
    const freshResult = await prober.probe({ fresh: true })
    expect(freshResult?.port).toBe(7849)
    expect(store.value).toBe(7849)

    // The slower older probe now settles null; it must not clear cachedPort or poison negative cache.
    releaseStaleProbe()
    expect(await stalePromise).toBeNull()
    expect(store.value).toBe(7849)

    // Next passive probe still hits cached 7849 in a single fetch.
    requested.length = 0
    const next = await prober.probe()
    expect(next?.port).toBe(7849)
    expect(requested).toEqual([pingUrl(7849)])
  })
})

describe('postRevoke', () => {
  test('returns true on a 2xx', async () => {
    const fetchFn = vi.fn(async () => ok({ ok: true })) as unknown as typeof fetch
    expect(await postRevoke(7849, 'tok', fetchFn)).toBe(true)
    expect((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(revokeUrl(7849))
  })
  test('returns false on a non-2xx', async () => {
    const fetchFn = vi.fn(async () => notOk()) as unknown as typeof fetch
    expect(await postRevoke(7849, 'tok', fetchFn)).toBe(false)
  })
  test('returns false when fetch throws', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('down')
    }) as unknown as typeof fetch
    expect(await postRevoke(7849, 'tok', fetchFn)).toBe(false)
  })
})

describe('getFolders', () => {
  test('sends the auth headers and returns the listing', async () => {
    const body = { vaultId: 'v1', vaultName: 'Notes', folders: ['Reading', ''] }
    const fetchFn = vi.fn(async () => ok(body))
    expect(await getFolders(7849, 'tok', fetchFn as unknown as typeof fetch)).toEqual({
      vaultId: 'v1',
      vaultName: 'Notes',
      folders: ['Reading']
    })
    expect(fetchFn).toHaveBeenCalledWith('http://127.0.0.1:7849/folders', {
      method: 'POST',
      headers: captureHeaders('tok')
    })
  })
  test('returns null for a closed vault, a bad shape, or no server', async () => {
    const closed = async () => new Response('{"error":"vault-closed"}', { status: 503 })
    const bad = async () => ok({ folders: ['x'] })
    const down = async () => {
      throw new TypeError('fetch failed')
    }
    for (const f of [closed, bad, down]) {
      expect(await getFolders(7849, 'tok', f as unknown as typeof fetch)).toBeNull()
    }
  })
})
