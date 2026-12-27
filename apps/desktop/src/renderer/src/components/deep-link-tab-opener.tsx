import { useEffect } from 'react'
import { parsePdfHighlightUri } from '@memry/contracts/pdf-highlights-api'
import { useTabActions } from '@/contexts/tabs'
import { useOpenPdfHighlight } from '@/components/pdf-annotations/pdf-highlight-navigation'
import { createLogger } from '@/lib/logger'
import { tabFromMemryHref } from '@/lib/memry-links'
import { getVaultSwitchState } from '@/lib/vault-switch-state'
import { onDeepLinkOpenRequested } from '@/services/deep-link-service'

const log = createLogger('DeepLink')

/**
 * Opens a `memry://` link from outside the app through the resolver a click on the same link
 * uses. Mount only once the session restore has settled: RESTORE_SESSION replaces the whole tab
 * state, so a link that started the app and opened before it lands is wiped. Main holds the link
 * until this listener takes it (`deep_link_take_pending_link`). During a vault switch the leaving
 * workspace is still on screen, so a link stands down until the switch settles.
 */
export function DeepLinkTabOpener(): null {
  const { openTab } = useTabActions()
  const { openPdfHighlight } = useOpenPdfHighlight()

  useEffect(
    () =>
      onDeepLinkOpenRequested((url) => {
        if (getVaultSwitchState().pending !== null) return
        const highlightId = parsePdfHighlightUri(url)
        if (highlightId) {
          void openPdfHighlight(highlightId)
          return
        }
        // `now` stamps the focus token, as a click does, so the same link twice focuses again.
        const tab = tabFromMemryHref(url, { now: Date.now() })
        if (tab) openTab(tab)
        else log.warn('A link from outside the app named nothing to open')
      }),
    [openTab, openPdfHighlight]
  )

  return null
}
