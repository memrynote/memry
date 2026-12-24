import type { BillingStatusDto } from '../../../generated/bindings'

type Entitlement = Pick<BillingStatusDto, 'plan' | 'status' | 'expiresAt'>

/**
 * Mirrors the server's isPaidSyncEntitlementActive (apps/sync-server/src/services/entitlements.ts):
 * a paid plan, status `active`, and `expiresAt` (epoch seconds) not yet passed. The sync,
 * linking and Rust `is_paid` gates all apply this rule.
 */
export function hasActivePaidSync({ plan, status, expiresAt }: Entitlement): boolean {
  return (
    plan !== 'free' && status === 'active' && (expiresAt === null || expiresAt * 1000 > Date.now())
  )
}
