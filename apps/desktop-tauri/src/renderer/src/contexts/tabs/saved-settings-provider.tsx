import { settingsService } from '@/services/settings-service'
import { useEffect, useState, type ReactNode } from 'react'

import { createLogger } from '@/lib/logger'
import { TabProvider } from './context'
import type { TabSettings } from './types'

const log = createLogger('Tabs:SavedSettings')

/**
 * The open vault's tab provider. It builds the tab state only once the saved tab settings are
 * read, so the session restore decides from the user's "Restore session on start" and nothing
 * renders from the default first (#6765). An unreadable setting falls back to the defaults
 * (restore on): bringing the session back loses nothing, and the failure is logged.
 */
export function SavedSettingsTabProvider({
  children
}: {
  children: ReactNode
}): React.JSX.Element | null {
  const [settings, setSettings] = useState<Partial<TabSettings> | null>(null)

  useEffect(() => {
    let mounted = true
    void settingsService
      .getTabSettings()
      .catch((error: unknown) => {
        log.warn('could not read the saved tab settings; using the defaults', error)
        return {}
      })
      .then((saved) => {
        if (mounted) setSettings(saved)
      })
    return () => {
      mounted = false
    }
  }, [])

  if (!settings) return null
  return <TabProvider initialSettings={settings}>{children}</TabProvider>
}
