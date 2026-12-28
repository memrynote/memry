import { writePaddleGrant } from './billing-grants'
import { type SyncCadence, type SyncEntitlementStatus, type SyncPlan } from './entitlements'

interface PaddleEvent {
  event_id?: string
  event_type?: string
  occurred_at?: string
  occurredAt?: string
  eventId?: string
  eventType?: string
  data?: Record<string, unknown>
}

interface ParsedPaddleSignature {
  timestamp: number
  signatures: string[]
}

interface VerifyPaddleWebhookSignatureParams {
  rawBody: string
  header: string | null | undefined
  secret: string
  now?: number
}

interface EntitlementTarget {
  userId: string
  plan: SyncPlan
  /** `null` keeps whatever cadence is already stored (event carried no usable custom_data). */
  cadence: SyncCadence | null
}

const SIGNATURE_TOLERANCE_SECONDS = 300
const SUPPORTED_EVENTS = new Set([
  'transaction.completed',
  'subscription.created',
  'subscription.updated',
  'subscription.resumed',
  'subscription.paused',
  'subscription.canceled',
  'subscription.past_due'
])

export function parsePaddleSignatureHeader(header: string): ParsedPaddleSignature {
  const parts = header.split(';').map((part) => part.trim())
  const timestamp = Number(parts.find((part) => part.startsWith('ts='))?.slice(3))
  const signatures = parts
    .filter((part) => part.startsWith('h1='))
    .map((part) => part.slice(3))
    .filter(Boolean)

  return { timestamp, signatures }
}

export async function verifyPaddleWebhookSignature({
  rawBody,
  header,
  secret,
  now = Math.floor(Date.now() / 1000)
}: VerifyPaddleWebhookSignatureParams): Promise<void> {
  if (!header || !secret) {
    throw new Error('Invalid Paddle signature')
  }

  const parsed = parsePaddleSignatureHeader(header)
  if (!Number.isFinite(parsed.timestamp) || parsed.signatures.length === 0) {
    throw new Error('Invalid Paddle signature')
  }

  if (Math.abs(now - parsed.timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    throw new Error('Invalid Paddle signature')
  }

  const expected = await hmacSha256Hex(secret, `${parsed.timestamp}:${rawBody}`)
  if (!parsed.signatures.some((signature) => timingSafeEqualHex(signature, expected))) {
    throw new Error('Invalid Paddle signature')
  }
}

export async function applyPaddleWebhook(
  db: D1Database,
  event: PaddleEvent
): Promise<{ processed: boolean; userId: string | null }> {
  const eventType = event.event_type ?? event.eventType
  if (!eventType || !SUPPORTED_EVENTS.has(eventType)) {
    return { processed: false, userId: null }
  }

  const eventId = event.event_id ?? event.eventId ?? asString(event.data?.id)
  if (eventId) {
    const existing = await db
      .prepare('SELECT id FROM paddle_webhook_events WHERE id = ?')
      .bind(eventId)
      .first<{ id: string }>()

    if (existing) {
      return { processed: false, userId: null }
    }
  }

  const data = event.data ?? {}
  const target = await resolveEntitlementTarget(db, data)
  if (!target) {
    return { processed: false, userId: null }
  }

  const applied = await writePaddleGrant(db, {
    eventAtUs: eventMicroseconds(event.occurred_at ?? event.occurredAt),
    userId: target.userId,
    plan: target.plan,
    cadence: target.cadence ?? cadenceFromBillingCycle(data),
    status: normalizeStatus(eventType, asString(data.status)),
    paddleCustomerId: asString(data.customer_id ?? data.customerId),
    paddleSubscriptionId: asString(data.subscription_id ?? data.subscriptionId ?? data.id),
    paddleTransactionId: eventType.startsWith('transaction.') ? asString(data.id) : null,
    expiresAt: parseTimestamp(readBillingPeriodEndsAt(eventType, data))
  })

  if (eventId) {
    await db
      .prepare(
        'INSERT INTO paddle_webhook_events (id, event_type, processed_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING'
      )
      .bind(eventId, eventType, Math.floor(Date.now() / 1000))
      .run()
  }

  return { processed: applied, userId: applied ? target.userId : null }
}

async function resolveEntitlementTarget(
  db: D1Database,
  data: Record<string, unknown>
): Promise<EntitlementTarget | null> {
  const customData = readCustomData(data)
  const userId = asString(customData.userId ?? customData.user_id ?? customData.memryUserId)
  const customPlan = normalizePlan(customData.plan)
  const customCadence = normalizeCadence(customData.cadence)

  if (userId && customPlan) {
    const user = await db
      .prepare('SELECT id FROM users WHERE id = ?')
      .bind(userId)
      .first<{ id: string }>()
    if (user) return { userId: user.id, plan: customPlan, cadence: customCadence }
  }

  const subscriptionId = asString(data.subscription_id ?? data.subscriptionId ?? data.id)
  if (subscriptionId) {
    const entitlement = await db
      // Paddle's own plan, not whichever store's grant sync_entitlements currently mirrors.
      .prepare(
        `SELECT e.user_id, COALESCE(g.plan, e.plan) AS plan
         FROM sync_entitlements e
         LEFT JOIN paddle_grants g ON g.user_id = e.user_id
         WHERE e.paddle_subscription_id = ?`
      )
      .bind(subscriptionId)
      .first<{ user_id: string; plan: SyncPlan }>()
    const plan = normalizePlan(entitlement?.plan)
    if (entitlement && plan) return { userId: entitlement.user_id, plan, cadence: customCadence }
  }

  return null
}

function readCustomData(data: Record<string, unknown>): Record<string, unknown> {
  const value = data.custom_data ?? data.customData
  if (!value || typeof value !== 'object') return {}

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
  const customData = value as Record<string, unknown>
  if (customData.app !== 'memry' || customData.entitlement !== 'sync') return {}
  return customData
}

function normalizePlan(value: unknown): SyncPlan | null {
  if (value === 'plus' || value === 'pro' || value === 'believer') return value
  return null
}

function normalizeCadence(value: unknown): SyncCadence | null {
  if (value === 'monthly' || value === 'annual' || value === 'lifetime') return value
  return null
}

/**
 * Fallback for subscriptions created before custom_data carried a cadence: the billing cycle on
 * the event itself says what they are actually billed on.
 */
function cadenceFromBillingCycle(data: Record<string, unknown>): SyncCadence | null {
  const value = data.billing_cycle ?? data.billingCycle
  if (!value || typeof value !== 'object') return null
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
  const interval = (value as Record<string, unknown>).interval
  if (interval === 'year') return 'annual'
  if (interval === 'month') return 'monthly'
  return null
}

function normalizeStatus(eventType: string, rawStatus: string | null): SyncEntitlementStatus {
  if (eventType === 'transaction.completed') return 'active'
  if (eventType === 'subscription.paused') return 'paused'
  if (eventType === 'subscription.canceled') return 'canceled'
  if (eventType === 'subscription.past_due') return 'past_due'

  switch (rawStatus) {
    case 'active':
    case 'trialing':
      return 'active'
    case 'past_due':
      return 'past_due'
    case 'paused':
      return 'paused'
    case 'canceled':
    case 'deleted':
      return 'canceled'
    default:
      return 'inactive'
  }
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? null : Math.floor(timestamp / 1000)
}

function eventMicroseconds(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  // Paddle can emit multiple events in one millisecond. Date.parse drops digits after the third.
  const fraction = value.match(/\.(\d+)/)?.[1] ?? ''
  return ms * 1000 + Number(fraction.slice(3, 6).padEnd(3, '0'))
}

function readBillingPeriodEndsAt(eventType: string, data: Record<string, unknown>): string | null {
  const value =
    eventType === 'transaction.completed'
      ? (data.billing_period ?? data.billingPeriod)
      : (data.current_billing_period ?? data.currentBillingPeriod)
  if (!value || typeof value !== 'object') return null
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
  const period = value as Record<string, unknown>
  return asString(period.ends_at ?? period.endsAt)
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function timingSafeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false

  let diff = 0
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  }
  return diff === 0
}
