import { useState, useEffect, useCallback } from 'react'
import { useT } from '@memry/i18n/renderer'
import { extractErrorMessage } from '@/lib/ipc-error'
import { syncService } from '@/services/sync-service'

interface StorageBreakdownData {
  used: number
  limit: number
  breakdown: {
    notes: number
    attachments: number
    crdt: number
    other: number
  }
}

export function useStorageUsage() {
  const { t } = useT('errors')
  const [data, setData] = useState<StorageBreakdownData | null>(null)
  const [loading, setLoading] = useState(true)
  // The rejection itself: a Tauri command rejects with a `CommandError` object, not an `Error`,
  // and its text is resolved in the current language when the hook renders.
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setFailure(null)
    try {
      const result = await syncService.getStorageBreakdown()
      setData(result)
    } catch (err) {
      setFailure({ cause: err })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      try {
        const result = await syncService.getStorageBreakdown()
        if (!cancelled) setData(result)
      } catch (err) {
        if (!cancelled) setFailure({ cause: err })
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()

    return () => {
      cancelled = true
    }
  }, [])

  const error = failure && extractErrorMessage(failure.cause, t('generic.somethingWentWrong'))

  return { data, loading, error, refresh }
}
