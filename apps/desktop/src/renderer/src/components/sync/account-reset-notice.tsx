import { useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { createLogger } from '@/lib/logger'
import { subscribeToEvent } from '@/services/tauri-event'
import { commands, events, type ResetView } from '../../../../generated/bindings'
import { CloudResetFlow } from './cloud-reset-flow'

const log = createLogger('AccountResetNotice')

export function RecoveryResetWarning(): React.JSX.Element | null {
  const { t } = useT('settings')
  const [warning, setWarning] = useState<string | null>(null)
  useEffect(
    () =>
      subscribeToEvent(events.resetCancellationUnconfirmedEvent, ({ message }) =>
        setWarning(message)
      ),
    []
  )
  if (!warning) return null
  const close = () => setWarning(null)
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle className="sr-only">{t('setup.cloudReset.check')}</DialogTitle>
        <CloudResetFlow
          initialStatus={{ state: 'unconfirmed', warning }}
          canCreateVault={false}
          onBack={close}
          onOffline={close}
        />
      </DialogContent>
    </Dialog>
  )
}

export function AccountResetNotice({
  canCreateVault
}: {
  canCreateVault: boolean
}): React.JSX.Element | null {
  const { t } = useT('settings')
  const [status, setStatus] = useState<ResetView | null>(null)
  useEffect(() => {
    let generation = 0
    async function loadStatus() {
      const request = ++generation
      try {
        const current = await commands.cloudResetStatus()
        if (request === generation) setStatus(current.state === 'none' ? null : current)
      } catch (error) {
        log.warn('Could not check cloud reset status', error)
      }
    }
    void loadStatus()
    const check = () => void loadStatus()
    const unsubscribe = subscribeToEvent(events.accountResumedEvent, check)
    window.addEventListener('online', check)
    window.addEventListener('focus', check)
    return () => {
      generation++
      unsubscribe()
      window.removeEventListener('online', check)
      window.removeEventListener('focus', check)
    }
  }, [])
  if (!status || (!canCreateVault && status.state !== 'scheduled' && status.state !== 'deleting')) {
    return null
  }
  const close = () => setStatus(null)
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle className="sr-only">{t('setup.cloudReset.reviewTitle')}</DialogTitle>
        <CloudResetFlow
          key={status.state === 'scheduled' ? status.requestId : status.state}
          initialStatus={status}
          canCreateVault={canCreateVault}
          onBack={close}
          onOffline={close}
        />
      </DialogContent>
    </Dialog>
  )
}
