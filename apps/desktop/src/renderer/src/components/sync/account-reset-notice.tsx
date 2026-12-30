import { useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { createLogger } from '@/lib/logger'
import { commands, type ResetView } from '../../../../generated/bindings'
import { CloudResetFlow } from './cloud-reset-flow'

const log = createLogger('AccountResetNotice')

export function AccountResetNotice(): React.JSX.Element | null {
  const { t } = useT('settings')
  const [status, setStatus] = useState<ResetView | null>(null)
  useEffect(() => {
    let active = true
    async function loadStatus() {
      try {
        const current = await commands.cloudResetStatus()
        if (active) setStatus(current.state === 'none' ? null : current)
      } catch (error) {
        log.warn('Could not check cloud reset status', error)
      }
    }
    void loadStatus()
    const check = () => void loadStatus()
    window.addEventListener('online', check)
    window.addEventListener('focus', check)
    return () => {
      active = false
      window.removeEventListener('online', check)
      window.removeEventListener('focus', check)
    }
  }, [])
  if (!status) return null
  const close = () => setStatus(null)
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle className="sr-only">{t('setup.cloudReset.reviewTitle')}</DialogTitle>
        <CloudResetFlow
          key={status.state === 'scheduled' ? status.requestId : status.state}
          initialStatus={status}
          onBack={close}
          onOffline={close}
        />
      </DialogContent>
    </Dialog>
  )
}
