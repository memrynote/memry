import { useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { CopyableLink } from '@/components/copyable-link'
import { subscribeToEvent } from '@/services/tauri-event'
import { events } from '../../../generated/bindings'

/**
 * A page the user waits on (the OneNote or Google sign-in, the checkout, the billing portal) that
 * no browser opened: its link to copy and open by hand (`ExternalLinkOfferedEvent`). A sign-in
 * keeps waiting meanwhile and finishes in the panel that started it.
 */
export function ExternalLinkOfferDialog(): React.JSX.Element | null {
  const { t } = useT('common')
  const [url, setUrl] = useState<string | null>(null)

  useEffect(
    () => subscribeToEvent(events.externalLinkOfferedEvent, (payload) => setUrl(payload.url)),
    []
  )

  if (url === null) return null

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) setUrl(null)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="text-base">{t('externalLink.title')}</DialogTitle>
          <DialogDescription>{t('externalLink.body')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-start">
          <CopyableLink
            key={url}
            url={url}
            label={t('externalLink.label')}
            copyLabel={t('externalLink.copy')}
            copiedText={t('externalLink.copied')}
            copyFailedText={t('externalLink.copyFailed')}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
