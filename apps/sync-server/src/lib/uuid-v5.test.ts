import { describe, expect, it } from 'vitest'

import { uuidv5 } from './uuid-v5'

describe('uuidv5', () => {
  // Standard RFC 4122 Appendix B / Python uuid.uuid5(NAMESPACE_DNS, 'python.org') vector.
  it('matches the RFC 4122 DNS namespace test vector', () => {
    const NAMESPACE_DNS = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
    expect(uuidv5(NAMESPACE_DNS, 'python.org')).toBe('886313e1-3b8a-5372-9b90-0c9aee199e5d')
  })

  it('is deterministic and produces valid version-5 variant-1 UUIDs', () => {
    const ns = '8b5c6e40-2f8a-4e8d-9d4e-7b6a5c4d3e2f'
    const first = uuidv5(ns, '550e8400-e29b-41d4-a716-446655440000')
    const second = uuidv5(ns, '550e8400-e29b-41d4-a716-446655440000')
    const other = uuidv5(ns, '550e8400-e29b-41d4-a716-446655440001')

    expect(first).toBe(second)
    expect(first).not.toBe(other)
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})
