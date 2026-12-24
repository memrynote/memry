export type PricingCadence = 'monthly' | 'annual'

export const PURCHASES_ENABLED = true

export function pricingTarget(tierId: string, cadence: string) {
  return `pricing:${tierId}:${cadence}`
}
