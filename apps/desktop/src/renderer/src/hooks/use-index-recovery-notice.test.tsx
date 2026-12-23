import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as vault from '@/services/vault-service'
import { useIndexRecoveryNotice } from './use-index-recovery-notice'

const toastFn = vi.fn()
vi.mock('sonner', () => ({ toast: (...a: unknown[]) => toastFn(...a) }))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

let recoveredCb: Parameters<typeof vault.onVaultIndexRecovered>[0] | null = null
const unsubscribe = vi.fn()

describe('useIndexRecoveryNotice', () => {
  beforeEach(() => {
    toastFn.mockClear()
    unsubscribe.mockClear()
    recoveredCb = null
    vi.spyOn(vault, 'onVaultIndexRecovered').mockImplementation((cb) => {
      recoveredCb = cb
      return unsubscribe
    })
  })

  it('says so, calmly, once the corrupt search index has been rebuilt', () => {
    renderHook(() => useIndexRecoveryNotice())

    // #when the main process reports it repaired the fts5 index by itself
    recoveredCb?.({ reason: 'corrupt', filesIndexed: 42, duration: 1200 })

    // #then the user finally learns why search went quiet — instead of zero
    // results forever with no explanation
    expect(toastFn).toHaveBeenCalledWith('toast.searchIndexRepaired', {
      description: 'toast.searchIndexRepairedHint'
    })
  })

  it('stays quiet while a brand-new vault builds its first index', () => {
    renderHook(() => useIndexRecoveryNotice())

    // 'missing' is the ordinary first-open case: nothing was damaged, so there
    // is nothing to reassure anyone about.
    recoveredCb?.({ reason: 'missing', filesIndexed: 3, duration: 40 })

    expect(toastFn).not.toHaveBeenCalled()
  })

  it('unsubscribes on unmount', async () => {
    const { unmount } = renderHook(() => useIndexRecoveryNotice())

    await waitFor(() => expect(recoveredCb).not.toBeNull())
    unmount()

    await waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1))
  })
})
