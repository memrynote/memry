import type {
  CaptureResponse,
  ExtractResponse,
  FetchPdfResponse,
  FlushResponse,
  PageMetrics,
  PairResponse,
  PopupMessage,
  ScreenshotResponse,
  StatusResponse
} from '@/lib/messages'
import type { ArticleCapture } from '@memry/article-extract'
import {
  claimToken,
  createPortProber,
  getTags,
  getFolders,
  pollUntil,
  type FolderList,
  type PortCacheStore,
  postCapture,
  postRevoke,
  requestPair
} from '@/lib/capture-client'
import { bytesToDataUrl, planStitch } from '@/lib/capture-modes'
import {
  badgeText,
  drainQueue,
  enqueue,
  isQueueable,
  isRetryable,
  queuedError,
  type QueuedCapture
} from '@/lib/capture-queue'
import { launchAndCapture } from '@/lib/launch-capture'
import {
  buildPdfDraft,
  checkPdfBytes,
  checkPdfContentLength,
  pdfFilenameFrom
} from '@/lib/pdf-capture'
import { hasOriginPermission } from '@/lib/capture-permissions'

const TOKEN_KEY = 'memry:capture-token'

async function getToken(): Promise<string | null> {
  const r = await browser.storage.local.get(TOKEN_KEY)
  const v = r[TOKEN_KEY]
  return typeof v === 'string' ? v : null
}

async function setToken(token: string): Promise<void> {
  await browser.storage.local.set({ [TOKEN_KEY]: token })
}

const PORT_KEY = 'memry:capture-port'
const LAST_PORT_KEY = 'memry:last-capture-port'

async function getOverridePort(): Promise<number | null> {
  const r = await browser.storage.local.get(PORT_KEY)
  const v = r[PORT_KEY]
  return typeof v === 'number' && Number.isInteger(v) ? v : null
}

const sessionPortCache: PortCacheStore = {
  async get() {
    const session = browser.storage.session
    if (!session) return null
    const r = await session.get(LAST_PORT_KEY)
    const v = r[LAST_PORT_KEY]
    return typeof v === 'number' && Number.isInteger(v) ? v : null
  },
  async set(port) {
    const session = browser.storage.session
    if (!session) return
    if (port === null) await session.remove(LAST_PORT_KEY)
    else await session.set({ [LAST_PORT_KEY]: port })
  }
}

const portProber = createPortProber({
  getOverridePort,
  cacheStore: sessionPortCache
})

// Probe the override or last known live port first, then scan the remaining range in parallel.
function probe(opts?: { fresh?: boolean }) {
  return portProber.probe(opts)
}

async function revoke(): Promise<{ ok: boolean }> {
  const found = await probe({ fresh: true })
  const token = await getToken()
  if (found && token) await postRevoke(found.port, token)
  await browser.storage.local.remove(TOKEN_KEY)
  return { ok: true }
}

async function getStatus(fresh = false): Promise<StatusResponse> {
  const found = await probe({ fresh })
  if (!found) return { connection: 'app-closed', port: null }
  const token = await getToken()
  // Not gated on ping.paired: Chrome sends no Origin on GET /ping, so it reads
  // false even for a paired extension. POST /folders checks the real pairing.
  const canPickFolder = !!token && found.ping.capabilities.includes('folders')
  if (found.ping.paired && token) return { connection: 'ready', port: found.port, canPickFolder }
  return { connection: 'needs-pairing', port: found.port, canPickFolder }
}

// Live from the desktop on every popup open; never written to extension storage.
async function listFolders(): Promise<FolderList | null> {
  const found = await probe()
  const token = await getToken()
  if (!found || !token || !found.ping.capabilities.includes('folders')) return null
  return getFolders(found.port, token)
}

async function pair(): Promise<PairResponse> {
  const found = await probe({ fresh: true })
  if (!found) return { ok: false, error: 'app-closed' }
  const status = await requestPair(found.port)
  if (status === 'error') return { ok: false, error: 'pair-failed' }
  // 'already-paired': token is available immediately — short 5s poll.
  // 'pending': desktop approval window opened; the user has 120s to Allow.
  const timeoutMs = status === 'already-paired' ? 5000 : 120_000
  const claim = await pollUntil(() => claimToken(found.port), { intervalMs: 1500, timeoutMs })
  if (!claim) return { ok: false, error: 'pair-timeout' }
  if (!claim.ok) return claim
  await setToken(claim.token)
  return { ok: true }
}

async function ensurePaired(): Promise<PairResponse> {
  const status = await getStatus(true)
  return status.connection === 'ready' ? { ok: true } : pair()
}

async function waitForServer(): Promise<boolean> {
  const found = await pollUntil(() => probe({ fresh: true }), {
    intervalMs: 800,
    timeoutMs: 20_000
  })
  return found !== null
}

async function openApp(): Promise<void> {
  await browser.tabs.create({ url: 'memry://open' }).catch(() => {})
}

async function fetchTags(): Promise<string[]> {
  const found = await probe()
  const token = await getToken()
  return found && token ? getTags(found.port, token) : []
}

async function capture(body: ArticleCapture): Promise<CaptureResponse> {
  const found = await probe({ fresh: true })
  if (!found) return { ok: false, error: 'app-closed' }
  const token = await getToken()
  if (!token) return { ok: false, error: 'bad-token' }
  return postCapture(found.port, token, body)
}

// ponytail: best-effort cap on full-page height; very tall photo-heavy pages may still exceed
// /capture's 25MB body cap (base64 inflates the bytes) and 413. Upgrade path: downscale or JPEG-encode.
const MAX_SHOT_HEIGHT = 15000
const SETTLE_MS = 400 // wait between scroll and capture; also honors captureVisibleTab's ~2/sec limit

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function grabScreenshot(): Promise<ScreenshotResponse> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  if (!tab?.id || tab.windowId == null) return { ok: false, error: 'no-tab' }
  const tabId = tab.id
  const windowId = tab.windowId
  try {
    const metrics: PageMetrics | undefined = await browser.tabs.sendMessage(tabId, {
      type: 'GET_PAGE_METRICS'
    })
    if (!metrics) return { ok: false, error: 'no-metrics' }
    const plan = planStitch({ ...metrics, maxHeight: MAX_SHOT_HEIGHT })
    const canvas = new OffscreenCanvas(plan.width, plan.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) return { ok: false, error: 'no-canvas' }
    try {
      for (const slice of plan.slices) {
        await browser.tabs.sendMessage(tabId, { type: 'SCROLL_TO', y: slice.scrollY })
        await sleep(SETTLE_MS)
        const shot = await browser.tabs.captureVisibleTab(windowId, { format: 'png' })
        const bmp = await createImageBitmap(await (await fetch(shot)).blob())
        ctx.drawImage(bmp, 0, slice.drawY)
        bmp.close()
      }
    } finally {
      // Always restore the user's scroll position, even if a capture threw.
      await browser.tabs
        .sendMessage(tabId, { type: 'SCROLL_TO', y: metrics.scrollY })
        .catch(() => {})
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return { ok: true, dataUrl: bytesToDataUrl(bytes, 'image/png') }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
}

// Re-fetch the tab's PDF with the user's cookies. Content scripts never run in
// Chrome's or Firefox's PDF viewer, so re-fetching is the only way to reach the
// bytes. Requires the page origin's host permission, which the popup requests on
// the Send click.
async function fetchPdf(url: string): Promise<FetchPdfResponse> {
  try {
    const res = await fetch(url, { credentials: 'include' })
    if (!res.ok) return { ok: false, error: 'pdf-fetch-failed' }
    // Bail on a declared oversize BEFORE buffering: arrayBuffer() on a hostile or
    // mislabelled multi-gigabyte body would OOM the service worker.
    const declared = checkPdfContentLength(res.headers.get('content-length'))
    if (!declared.ok) return declared
    const bytes = new Uint8Array(await res.arrayBuffer())
    const check = checkPdfBytes(bytes)
    if (!check.ok) return check
    return {
      ok: true,
      dataUrl: bytesToDataUrl(bytes, 'application/pdf'),
      filename: pdfFilenameFrom(url, res.headers.get('content-disposition'))
    }
  } catch {
    return { ok: false, error: 'pdf-fetch-failed' }
  }
}

const QUEUE_KEY = 'memry:capture-queue'
const FLUSH_ALARM = 'memry-flush'

interface FlushResult {
  outcomes: Map<string, CaptureResponse>
  remaining: number
}

let flushing: Promise<FlushResult> | null = null

async function readQueue(): Promise<QueuedCapture[]> {
  const r = await browser.storage.local.get(QUEUE_KEY)
  const v = r[QUEUE_KEY]
  const queue: QueuedCapture[] = Array.isArray(v) ? v : []
  return queue
}

async function writeQueue(queue: QueuedCapture[]): Promise<void> {
  await browser.storage.local.set({ [QUEUE_KEY]: queue })
}

async function setBadge(count: number): Promise<void> {
  await browser.action.setBadgeText({ text: badgeText(count) })
  if (count > 0) await browser.action.setBadgeBackgroundColor({ color: '#E56458' })
}

async function restoreQueueBadge(): Promise<void> {
  await setBadge((await readQueue()).length)
}

// Brief "that didn't work" badge for the keyboard shortcut, which has no popup to
// report into. Reverts to the queue count after 2s.
async function flashErrorBadge(): Promise<void> {
  await browser.action.setBadgeText({ text: '!' })
  await browser.action.setBadgeBackgroundColor({ color: '#E56458' })
  setTimeout(() => void restoreQueueBadge(), 2000)
}

// The outcome for flows the popup may not live to see: the keyboard shortcut and
// the launch flow. A queued capture already shows its count badge.
async function reportByBadge(res: CaptureResponse): Promise<void> {
  if (res.ok) {
    await browser.action.setBadgeText({ text: '✓' })
    await browser.action.setBadgeBackgroundColor({ color: '#3B873E' })
    setTimeout(() => void restoreQueueBadge(), 2000)
  } else if (res.error !== 'queued' && res.error !== 'queued-vault-closed') {
    await flashErrorBadge()
  }
}

async function ensureFlushAlarm(): Promise<void> {
  const existing = await browser.alarms.get(FLUSH_ALARM)
  if (!existing) await browser.alarms.create(FLUSH_ALARM, { periodInMinutes: 1 })
}

async function stopFlushAlarm(): Promise<void> {
  await browser.alarms.clear(FLUSH_ALARM)
}

async function enqueueCapture(body: ArticleCapture): Promise<string> {
  const id = crypto.randomUUID()
  const queue = enqueue(await readQueue(), { id, capture: body, queuedAt: Date.now() })
  await writeQueue(queue)
  await setBadge(queue.length)
  await ensureFlushAlarm()
  return id
}

// Try the live server once and drain queued items oldest-first. Drop on success
// or permanent failure; stop the pass (keep the rest) the moment the server is
// unreachable or has no vault open.
// Re-entrancy guard: concurrent callers share ONE in-flight flush pass so the
// same queued item is never POSTed twice.
function flushQueue(fresh = false): Promise<FlushResult> {
  if (flushing) return flushing
  flushing = (async (): Promise<FlushResult> => {
    const queue = await readQueue()
    if (queue.length === 0) {
      await stopFlushAlarm()
      return { outcomes: new Map(), remaining: 0 }
    }
    const found = await probe({ fresh })
    const token = await getToken()
    if (!found || !token) return { outcomes: new Map(), remaining: queue.length }
    const { outcomes, settled } = await drainQueue(queue, (c) => postCapture(found.port, token, c))
    for (const id of settled) {
      const res = outcomes.get(id)
      if (res && !res.ok) console.warn('[memry] dropping unsendable queued capture', id, res.error)
    }
    // Re-read so a capture enqueued while this pass was posting is not overwritten.
    const remaining = (await readQueue()).filter((q) => !settled.has(q.id))
    await writeQueue(remaining)
    await setBadge(remaining.length)
    if (remaining.length === 0) await stopFlushAlarm()
    return { outcomes, remaining: remaining.length }
  })().finally(() => {
    flushing = null
  })
  return flushing
}

async function deliverQueued(id: string): Promise<CaptureResponse> {
  // A pass already in flight may have started after this id was enqueued.
  const earlier = flushing ? (await flushing).outcomes.get(id) : undefined
  if (earlier && (earlier.ok || !isRetryable(earlier.error))) return earlier
  return (await flushQueue()).outcomes.get(id) ?? { ok: false, error: 'network' }
}

// Capture, or queue it for retry when the server is unreachable or has no vault
// open. Permanent errors (bad token, invalid payload) pass straight through.
async function captureOrQueue(body: ArticleCapture): Promise<CaptureResponse> {
  const res = await capture(body)
  if (res.ok) {
    void flushQueue()
    return res
  }
  if (isRetryable(res.error) && isQueueable(body)) {
    await enqueueCapture(body)
    return { ok: false, error: queuedError(res.error) }
  }
  return res
}

async function flushForPopup(): Promise<FlushResponse> {
  const { outcomes, remaining } = await flushQueue(true)
  const flushed = [...outcomes.values()].filter((res) => res.ok).length
  return { flushed, remaining }
}

export default defineBackground(() => {
  // oxlint-disable-next-line typescript/no-misused-promises -- listener returns a Promise as the async sendResponse
  browser.runtime.onMessage.addListener((message: PopupMessage) => {
    switch (message.type) {
      case 'GET_STATUS':
        return getStatus(Boolean(message.fresh)).then((status) => {
          if (status.connection === 'ready') void flushQueue()
          return status
        })
      case 'PAIR':
        return pair()
      case 'CAPTURE':
        return captureOrQueue(message.capture)
      case 'LAUNCH_AND_CAPTURE':
        return launchAndCapture(message.capture, {
          enqueue: enqueueCapture,
          openApp,
          waitForServer,
          ensurePaired,
          deliverQueued,
          send: captureOrQueue
        }).then(async (res) => {
          await reportByBadge(res)
          return res
        })
      case 'GRAB_SCREENSHOT':
        return grabScreenshot()
      case 'FETCH_PDF':
        return fetchPdf(message.url)
      case 'FLUSH_QUEUE':
        return flushForPopup()
      case 'REVOKE':
        return revoke()
      case 'GET_TAGS':
        return fetchTags()
      case 'GET_FOLDERS':
        return listFolders()
      default:
        return undefined
    }
  })

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === FLUSH_ALARM) void flushQueue()
  })

  // oxlint-disable-next-line typescript/no-misused-promises -- async handler; browser ignores the returned promise
  browser.commands.onCommand.addListener(async (command) => {
    if (command !== 'capture-page') return
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    if (!tab?.id) return
    // The content script is declared on *://*/* and auto-injected, so messaging
    // it needs no activeTab grant. It is absent on chrome://, the Web Store, and
    // PDFs — sendMessage rejects there, which we surface as a brief error badge.
    const extracted: ExtractResponse = await browser.tabs
      .sendMessage(tab.id, { type: 'EXTRACT' })
      .catch(() => ({ ok: false, error: 'no-content-script' }))
    let payload = extracted.ok ? extracted.capture : null
    // The content script is absent on a PDF tab. We cannot prompt for site access
    // from a service worker (no user gesture), so this only works for an origin
    // the user already approved through the popup.
    if (!payload && tab.url && (await hasOriginPermission(tab.url))) {
      const draft = buildPdfDraft({ url: tab.url, title: tab.title })
      const pdf = draft ? await fetchPdf(tab.url) : null
      if (draft && pdf?.ok) {
        payload = { ...draft, pdfDataUrl: pdf.dataUrl, pdfFilename: pdf.filename }
      }
    }
    if (!payload) {
      await flashErrorBadge()
      return
    }
    // On Firefox MV3 the loopback host permission is opt-in and can only be
    // requested from a user-gesture page — the popup — so this background
    // shortcut cannot prompt for it. Until it is granted, the loopback fetch
    // fails. A queueable capture is then stored for the retry alarm (the badge
    // shows the count) and flushes once the user grants access by saving from the
    // popup once. A PDF is NOT queueable — megabytes of base64 would blow Chrome's
    // 10MB storage.local cap — so it is simply lost, and the error badge is the
    // only signal the user gets. The same applies whenever the desktop app is
    // closed.
    await reportByBadge(await captureOrQueue(payload))
  })

  // Restore the badge + retry alarm whenever the service worker (re)starts.
  void (async () => {
    const queue = await readQueue()
    await setBadge(queue.length)
    if (queue.length > 0) await ensureFlushAlarm()
  })()
})
