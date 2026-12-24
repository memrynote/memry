import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useCountdown } from './use-countdown'

const NOW_S = Math.floor(new Date('2026-05-10T12:00:00.000Z').getTime() / 1000)

describe('useCountdown', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW_S * 1000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a regenerated future expiry at once after the old one expired', () => {
    const { result, rerender } = renderHook(({ expiresAt }) => useCountdown(expiresAt), {
      initialProps: { expiresAt: NOW_S + 5 }
    })
    act(() => {
      vi.advanceTimersByTime(5_000)
    })
    expect(result.current.isExpired).toBe(true)

    rerender({ expiresAt: NOW_S + 5 + 300 })

    expect(result.current.isExpired).toBe(false)
    expect(result.current.formattedTime).toBe('5:00')

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(result.current.formattedTime).toBe('4:59')
  })

  it('shows an already-past new expiry as expired and stops the old countdown', () => {
    const { result, rerender } = renderHook(({ expiresAt }) => useCountdown(expiresAt), {
      initialProps: { expiresAt: NOW_S + 120 }
    })
    expect(result.current.formattedTime).toBe('2:00')

    rerender({ expiresAt: NOW_S - 10 })

    expect(result.current.isExpired).toBe(true)
    expect(result.current.formattedTime).toBe('0:00')

    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    expect(result.current.isExpired).toBe(true)
    expect(result.current.formattedTime).toBe('0:00')
    expect(vi.getTimerCount()).toBe(0)
  })
})
