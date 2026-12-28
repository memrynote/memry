import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

function referenceSplitCamelCase(str: string): string {
  return str
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/(\d+)/g, ' $1 ')
    .replace(/Icon$/, '')
    .toLowerCase()
    .trim()
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
  vi.doUnmock('@/lib/hugeicon-renderer')
})

describe('useHugeIconPicker', () => {
  it('caches the sorted catalog across remounts without reloading or flashing loading state', async () => {
    const loadAllIcons = vi.fn().mockResolvedValue({
      ZebraIcon: ['zebra'],
      AlphaIcon: ['alpha'],
      Calendar02Icon: ['cal2'],
      lowercaseIcon: ['ignored'],
      NotAnExport: ['ignored']
    })
    vi.doMock('@/lib/hugeicon-renderer', () => ({ loadAllIcons }))

    const { useHugeIconPicker } = await import('./use-hugeicon-picker')

    const first = renderHook(() => useHugeIconPicker())
    expect(first.result.current.isLoading).toBe(true)
    await waitFor(() => expect(first.result.current.isLoading).toBe(false))
    expect(first.result.current.icons.map((i) => i.name)).toEqual([
      'AlphaIcon',
      'Calendar02Icon',
      'ZebraIcon'
    ])
    expect(loadAllIcons).toHaveBeenCalledTimes(1)
    first.unmount()

    // Reopening the Icons tab uses the cached catalog synchronously with zero reload.
    const second = renderHook(() => useHugeIconPicker())
    expect(second.result.current.isLoading).toBe(false)
    expect(second.result.current.icons.map((i) => i.name)).toEqual([
      'AlphaIcon',
      'Calendar02Icon',
      'ZebraIcon'
    ])
    expect(loadAllIcons).toHaveBeenCalledTimes(1)
    second.unmount()
  })

  it('coalesces concurrent mounts onto a single in-flight catalog load', async () => {
    let resolveIcons!: (mod: Record<string, unknown>) => void
    const loadAllIcons = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveIcons = resolve
        })
    )
    vi.doMock('@/lib/hugeicon-renderer', () => ({ loadAllIcons }))

    const { useHugeIconPicker } = await import('./use-hugeicon-picker')

    const hookA = renderHook(() => useHugeIconPicker())
    const hookB = renderHook(() => useHugeIconPicker())
    expect(loadAllIcons).toHaveBeenCalledTimes(1)
    expect(hookA.result.current.isLoading).toBe(true)
    expect(hookB.result.current.isLoading).toBe(true)

    act(() => {
      resolveIcons({ BetaIcon: ['beta'], AlphaIcon: ['alpha'] })
    })

    await waitFor(() => expect(hookA.result.current.isLoading).toBe(false))
    await waitFor(() => expect(hookB.result.current.isLoading).toBe(false))
    expect(hookA.result.current.icons.map((i) => i.name)).toEqual(['AlphaIcon', 'BetaIcon'])
    expect(hookB.result.current.icons).toBe(hookA.result.current.icons)
    expect(loadAllIcons).toHaveBeenCalledTimes(1)
  })

  it('does not cache rejected loads and recovers on the next mount', async () => {
    const loadAllIcons = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk load failed'))
      .mockResolvedValueOnce({ StarIcon: ['star'] })
    vi.doMock('@/lib/hugeicon-renderer', () => ({ loadAllIcons }))

    const { useHugeIconPicker } = await import('./use-hugeicon-picker')

    const failed = renderHook(() => useHugeIconPicker())
    await waitFor(() => expect(failed.result.current.isLoading).toBe(false))
    expect(failed.result.current.icons).toEqual([])
    failed.unmount()

    const retry = renderHook(() => useHugeIconPicker())
    await waitFor(() => expect(retry.result.current.isLoading).toBe(false))
    expect(retry.result.current.icons.map((i) => i.name)).toEqual(['StarIcon'])
    expect(loadAllIcons).toHaveBeenCalledTimes(2)
  })

  it('matches the real @hugeicons/core-free-icons catalog with 100% search parity across 12 queries', async () => {
    const realMod = (await import('@hugeicons/core-free-icons')) as Record<string, unknown>
    const { useHugeIconPicker } = await import('./use-hugeicon-picker')

    const expectedAll = Object.keys(realMod)
      .filter((key) => key.endsWith('Icon') && key[0] === key[0].toUpperCase())
      .toSorted((a, b) => a.localeCompare(b))

    const { result } = renderHook(() => useHugeIconPicker())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.icons.length).toBe(expectedAll.length)
    expect(result.current.icons.length).toBeGreaterThan(5000)

    const queries = [
      '',
      '   ',
      'calendar',
      'arrow',
      'ARROW UP',
      'file 01',
      'ai',
      '3d',
      'pdf',
      'user check',
      ' arrow',
      'zzzznonexistent'
    ]

    for (const query of queries) {
      act(() => result.current.setSearch(query))
      const expected = !query.trim()
        ? expectedAll
        : expectedAll.filter((name) => referenceSplitCamelCase(name).includes(query.toLowerCase()))
      expect(result.current.icons.map((icon) => icon.name)).toEqual(expected)
    }
  })
})
