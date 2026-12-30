import type ModuleFullNoExternal from 'posthog-js/dist/module.full.no-external'
// posthog-js has no package.json "exports"/"browser" field, so the bare
// specifier resolves to the lean dist/module.js bundle, which has no rrweb
// compiled in and lazy-loads /static/recorder.js as a <script> for replay.
// disable_external_dependency_loading blocks that fetch, so session replay
// silently never starts. This subpath bundles rrweb in directly — which is also
// why it is ~165KB over the wire, and why `load()` below imports it dynamically
// instead of at module scope. See the comment on `load`.
type PostHog = typeof ModuleFullNoExternal

export type LandingEventName =
  | 'landing_scroll_25'
  | 'landing_scroll_50'
  | 'landing_scroll_75'
  | 'landing_scroll_100'
  | 'landing_nav_click'
  | 'landing_pricing_cadence_change'
  | 'landing_pricing_cta_click'
  | 'landing_download_click'
  | 'landing_download_share'
  | 'landing_external_click'
  | 'landing_demo_start'
  | 'landing_demo_pause'
  | 'landing_demo_resume'
  | 'landing_demo_progress_25'
  | 'landing_demo_progress_50'
  | 'landing_demo_progress_75'
  | 'landing_demo_complete'
  | 'landing_demo_mute'
  | 'landing_demo_unmute'
  | 'landing_hero_demo_open'
  | 'landing_calculator_bundle_select'
  | 'landing_account_open'
  | 'landing_account_signin'
  | 'landing_account_signout'
  | 'landing_newsletter_submit'
  | 'landing_newsletter_success'
  | 'landing_newsletter_error'
  | 'landing_ios_beta_submit'
  | 'landing_ios_beta_success'
  | 'landing_ios_beta_error'

export type LandingCampaignKey =
  | 'utm_source'
  | 'utm_medium'
  | 'utm_campaign'
  | 'utm_content'
  | 'utm_term'

export type LandingCampaignData = Partial<Record<LandingCampaignKey, string>>

export type LandingEventData = {
  page: string
  target: string
} & LandingCampaignData

export type LandingPageViewData = {
  page: string
} & LandingCampaignData

const CAMPAIGN_PARAM_KEYS: readonly LandingCampaignKey[] = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term'
]
const CAMPAIGN_VALUE_LIMIT = 120

function stripQueryAndHash(value: string): string {
  return value.split(/[?#]/)[0] || 'unknown'
}

function normalizeCampaignValue(value: string): string | undefined {
  const normalized = value.trim()
  if (!normalized || /[\r\n]/.test(normalized)) return undefined
  return normalized.slice(0, CAMPAIGN_VALUE_LIMIT)
}

export function readLandingCampaignParams(search: string): LandingCampaignData {
  const campaign: LandingCampaignData = {}
  const params = new URLSearchParams(search)

  for (const key of CAMPAIGN_PARAM_KEYS) {
    const value = params.get(key)
    if (!value) continue

    const normalized = normalizeCampaignValue(value)
    if (normalized) campaign[key] = normalized
  }

  return campaign
}

export function createLandingEventData(
  target: string,
  pathname: string,
  search = ''
): LandingEventData {
  return {
    page: stripQueryAndHash(pathname),
    target: stripQueryAndHash(target),
    ...readLandingCampaignParams(search)
  }
}

export function createLandingPageViewData(pathname: string, search = ''): LandingPageViewData {
  return {
    page: stripQueryAndHash(pathname),
    ...readLandingCampaignParams(search)
  }
}

// Microsoft Office / Outlook SafeLinks pre-fetches links out of email and
// injects its own scanner into the page. When the scanner loses the object
// handle it is holding, it rejects a non-Error COM value, which posthog-js
// reports as an `$exception` with no type and no usable stack:
//
//   Non-Error promise rejection captured with value:
//   Object Not Found Matching Id:1, MethodName:update, ParamCount:4
//
// It is not our code: `MethodName` / `ParamCount` are a COM bridge's idioms and
// appear nowhere in this repo, the `Id:N` counter is the scanner's own object
// handle, and it arrives in same-day bursts from a handful of readers a few
// times a quarter. Dropped here so it never reaches the error list.
//
// Deliberately narrow — matching only this exact COM signature. A broad "drop
// every non-Error rejection" rule would hide real bugs.
const SAFELINKS_SCANNER_REJECTION = /Object Not Found Matching Id:\d+, MethodName:update/

// Only the exception fields, never the whole property bag: it can be large and
// carries no other place this string could legitimately appear.
const EXCEPTION_MESSAGE_KEYS = ['$exception_values', '$exception_list', '$exception_message']

function asSearchableText(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

export function isSafeLinksScannerException(
  event: { event?: string; properties?: Record<string, unknown> } | null | undefined
): boolean {
  if (event?.event !== '$exception') return false
  const properties = event.properties
  if (!properties) return false

  return EXCEPTION_MESSAGE_KEYS.some((key) => {
    const value = properties[key]
    if (value === undefined || value === null) return false
    return SAFELINKS_SCANNER_REJECTION.test(asSearchableText(value))
  })
}

// rrweb — the recorder posthog-js bundles for session replay — walks the DOM from a
// MutationObserver. On Firefox it can be handed a node it is not allowed to read
// (an extension-injected or otherwise privileged subtree), and every mutation on that
// node throws again:
//
//   SecurityError: Permission to call 'get parentNode' denied.
//   Permission denied to access property "nodeType"
//
// One Firefox 154/Windows session logged 1,760 of these in 467s (~4/sec) with 0
// keypresses. The throw is inside the vendored recorder — the reported source is our
// own `/assets/posthog-<hash>.js` chunk, not app code — so there is nothing here to fix:
// the page has no iframes and creates none of the nodes involved. Dropped so the
// observability tool cannot bury real exceptions by reporting on itself.
//
// Deliberately narrow on both axes: the message must be one of these two DOM-permission
// strings AND the exception must be sourced to the posthog chunk (a stable name, see the
// `manualChunks` entry in vite.config.ts). A DOM-permission error thrown from app code
// still reaches error tracking.
const RECORDER_DOM_PERMISSION =
  /Permission to call '[^']+' denied|Permission denied to access property/
const RECORDER_CHUNK_SOURCE = /\/assets\/posthog-[^/"\s]*\.js/

const EXCEPTION_SOURCE_KEYS = ['$exception_sources', '$exception_list', '$exception_source']

export function isReplayRecorderException(
  event: { event?: string; properties?: Record<string, unknown> } | null | undefined
): boolean {
  if (event?.event !== '$exception') return false
  const properties = event.properties
  if (!properties) return false

  const matches = (keys: readonly string[], pattern: RegExp): boolean =>
    keys.some((key) => {
      const value = properties[key]
      if (value === undefined || value === null) return false
      return pattern.test(asSearchableText(value))
    })

  return (
    matches(EXCEPTION_MESSAGE_KEYS, RECORDER_DOM_PERMISSION) &&
    matches(EXCEPTION_SOURCE_KEYS, RECORDER_CHUNK_SOURCE)
  )
}

// Product analytics + session replay via posthog-js, direct to PostHog's
// reverse-proxy subdomain. Session replay cannot be server-proxied, so this
// replaces the old sendBeacon/fetch pipe into sync-server. `load` no-ops when
// there is no window (SSR/prerender) or no PostHog key configured, and only
// initialises once.
//
// The module is fetched on demand rather than at import time: bundled with rrweb
// it is the single largest dependency on the site, and a static import made it a
// modulepreload in the entry graph, competing for bandwidth with first paint. The
// first track call starts the download; calls made before it lands are queued on
// the same promise and replay in order once it resolves.
let posthogPromise: Promise<PostHog | null> | null = null

function load(): Promise<PostHog | null> {
  if (posthogPromise) return posthogPromise
  if (typeof window === 'undefined') return Promise.resolve(null)
  const key = import.meta.env.VITE_POSTHOG_KEY
  if (!key) return Promise.resolve(null)

  posthogPromise = import('posthog-js/dist/module.full.no-external').then(
    ({ default: posthog }) => {
      posthog.init(key, {
        api_host: import.meta.env.VITE_POSTHOG_HOST ?? 'https://e.memrynote.com',
        person_profiles: 'identified_only',
        disable_external_dependency_loading: true,
        capture_pageview: false,
        // Returning null drops the event before it is queued. Everything else is
        // passed through untouched.
        before_send: (event) =>
          isSafeLinksScannerException(event) || isReplayRecorderException(event) ? null : event,
        session_recording: {
          maskAllInputs: true,
          // maskAllInputs only covers <input>/<textarea> values; account, login
          // and checkout screens also render PII (email addresses, OTP-delivery
          // confirmations) as plain text nodes, which rrweb captures verbatim by
          // default. Elements tagged data-ph-mask have their text replaced with
          // asterisks in the replay snapshot. See ProfileSection.tsx and
          // Login.tsx for the tagged subtrees.
          maskTextSelector: '[data-ph-mask]'
        }
      })
      // vite build always runs in 'production' MODE, including Vercel preview
      // deploys, so MODE alone can't separate them. VERCEL_ENV can ('production' |
      // 'preview' | 'development'); vite.config.ts forwards it as
      // VITE_VERCEL_ENV since Vite only exposes VITE_-prefixed vars. Fall back to
      // the MODE check for local dev and any non-Vercel build, where
      // VITE_VERCEL_ENV is unset.
      const vercelEnv = import.meta.env.VITE_VERCEL_ENV
      posthog.register({
        environment:
          vercelEnv || (import.meta.env.MODE === 'production' ? 'production' : 'development')
      })
      return posthog
    }
  )

  return posthogPromise
}

// Every property that depends on "when the call happened" is read here, eagerly,
// and only the send is deferred — otherwise a capture queued during load would
// report whatever route the visitor had reached by the time the chunk landed.
function send(capture: (posthog: PostHog) => void): void {
  void load().then((posthog) => {
    if (posthog) capture(posthog)
  })
}

export function trackLandingPageView(pathname: string, search = ''): void {
  const data = createLandingPageViewData(pathname, search)
  send((posthog) => posthog.capture('$pageview', data))
}

export function trackStar(source: string, action: 'shown' | 'clicked' | 'reported' | 'already') {
  if (typeof window === 'undefined') return
  const data = createLandingEventData(source, window.location.pathname, window.location.search)
  send((client) => client.capture('github_star', { ...data, source, action }))
}

export function recordStarTotal(stars: number) {
  send((client) => client.capture('github_star_snapshot', { stars }))
}

export function trackLandingEvent(name: LandingEventName, target: string): void {
  if (typeof window === 'undefined') return
  const data = createLandingEventData(target, window.location.pathname, window.location.search)
  send((posthog) => posthog.capture(name, data))
}

// Autocapture only sees exceptions that reach the top. Anything we catch and
// turn into a friendly message has to be reported by hand, or the failure goes
// dark in Error Tracking.
export function trackLandingException(error: unknown, context: string): void {
  send((posthog) => posthog.captureException(error, { context }))
}
