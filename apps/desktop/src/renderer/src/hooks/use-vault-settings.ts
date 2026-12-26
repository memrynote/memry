import { useCallback, useEffect, useRef, useState } from 'react'
import { useVaultScope } from '@/contexts/vault-scope'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import { onSettingsChanged } from '@/services/settings-service'
import { onVaultStatusChanged } from '@/services/vault-service'

export function useVaultSettings<T extends object>(
  group: 'general' | 'features',
  defaults: T,
  read: () => Promise<T>,
  describeError: (error: unknown) => string = extractErrorMessage
) {
  const scope = useVaultScope()
  const [settings, setSettings] = useState(defaults)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Each read owns the patches that landed after its snapshot, including local saves.
  const pending = useRef<Partial<T> | null>(null)
  const applyPatch = useCallback((patch: Partial<T>) => {
    if (pending.current) Object.assign(pending.current, patch)
    setSettings((previous) => mergeSettingsPatch(previous, patch))
  }, [])

  useEffect(() => {
    let stopRetry: (() => void) | undefined
    const load = async (openPath: string | null): Promise<void> => {
      if (scope !== null && scope !== openPath) {
        pending.current = null
        return
      }
      const changes: Partial<T> = {}
      pending.current = changes
      try {
        const saved = await read()
        if (pending.current !== changes) return
        stopRetry?.()
        stopRetry = undefined
        setSettings({ ...saved, ...changes })
        setError(null)
      } catch (err) {
        if (pending.current !== changes) return
        setError(describeError(err))
        // A deferred open publishes vault status after unlock, not a settings write.
        stopRetry ??= onVaultStatusChanged(({ isOpen, path }) => {
          if (!stopRetry) return
          if (isOpen) void load(path)
          else pending.current = null
        })
      }
      pending.current = null
      setIsLoading(false)
    }
    void load(scope)
    const stopChanges = onSettingsChanged((event) => {
      if (event.key === group) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the group key identifies the settings patch
        applyPatch(event.value as Partial<T>)
      }
    })
    return () => {
      pending.current = null
      stopRetry?.()
      stopRetry = undefined
      stopChanges()
    }
  }, [applyPatch, describeError, group, read, scope])

  return { settings, isLoading, error, setError, applyPatch }
}
