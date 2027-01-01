import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useSettingsNavigationLock } from '@/contexts/settings-modal-context'
import { Button } from '@/components/ui/button'
import { extractErrorMessage } from '@/lib/ipc-error'
import { linkingService } from '@/services/linking-service'
import { Loader2, X, AlertCircle } from '@/lib/icons'
import { useT } from '@memry/i18n/renderer'

const POLL_INTERVAL_MS = 3000

function formatSasCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`
}

interface LinkingVaultSummary {
  vaultUuid: string
  itemCount?: number
  createdAt?: number | null
}

interface LinkingPendingProps {
  sessionId: string
  verificationCode?: string
  onComplete?: () => void
  onPickVaults: (vaults: LinkingVaultSummary[]) => void
  onError: (error: string) => void
  onCancel: () => void
}

export function LinkingPending({
  sessionId,
  verificationCode,
  onComplete,
  onPickVaults,
  onError,
  onCancel
}: LinkingPendingProps): React.JSX.Element {
  const { t } = useT('settings')
  const { t: tCommon } = useT('common')
  const [status, setStatus] = useState<'waiting' | 'completing' | 'error'>('waiting')
  const [error, setError] = useState<string | null>(null)
  useSettingsNavigationLock(status === 'completing')
  const cancelPoll = useRef<() => void>(() => {})
  const accept = useEffectEvent((vaults?: LinkingVaultSummary[]) => {
    if (vaults?.length) {
      onPickVaults(vaults)
      return
    }
    setStatus('completing')
    onComplete?.()
    void linkingService.finalizeLinkingQr(sessionId).catch((err: unknown) => {
      const message = extractErrorMessage(err, t('setup.linking.deviceFailed'))
      setStatus('error')
      setError(message)
      onError(message)
    })
  })
  const fail = useEffectEvent((err: unknown) => {
    const message = extractErrorMessage(err, t('setup.linking.deviceFailed'))
    setStatus('error')
    setError(message)
    onError(message)
  })

  useEffect(() => {
    let active = true
    let started = false
    let timer = setTimeout(() => void poll(), 0)
    async function poll() {
      started = true
      try {
        const result = await linkingService.completeLinkingQr({ sessionId })
        if (!active) return
        if (result.success) {
          active = false
          accept(result.vaults)
          return
        }
        if (
          result.error &&
          result.error !== 'Session not yet approved' &&
          !result.error.includes('Too many requests')
        ) {
          fail(result.error)
          return
        }
      } catch (err) {
        if (!active) return
        if (!extractErrorMessage(err, '').includes('Too many requests')) {
          fail(err)
          return
        }
      }
      timer = setTimeout(() => void poll(), POLL_INTERVAL_MS)
    }
    cancelPoll.current = () => {
      clearTimeout(timer)
      if (active && started) void linkingService.cancelLinkingQr(sessionId)
      active = false
    }
    return cancelPoll.current
  }, [sessionId])

  const cancel = () => {
    cancelPoll.current()
    onCancel()
  }

  if (status === 'completing') {
    return (
      <output className="wizard-step-enter flex flex-col items-center justify-center py-12 gap-4">
        <Loader2
          className="size-8 animate-spin text-[var(--tint)] motion-reduce:animate-none"
          aria-hidden="true"
        />
        <p className="font-serif text-[15px] text-muted-foreground">
          {t('setup.linking.finishing')}
        </p>
      </output>
    )
  }

  if (status === 'error') {
    return (
      <div className="wizard-step-enter flex flex-col items-center justify-center py-12 gap-4">
        <div className="w-14 h-14 rounded-2xl bg-destructive/10 flex items-center justify-center">
          <AlertCircle className="w-7 h-7 text-destructive" />
        </div>
        <p className="text-sm text-destructive">{error}</p>
        <Button variant="outline" size="sm" onClick={cancel}>
          {t('setup.linking.goBack')}
        </Button>
      </div>
    )
  }

  return (
    <div
      className="wizard-step-enter flex flex-col items-center justify-center py-12 gap-4"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role kept: the semantic tag (output/progress/fieldset/etc.) brings default styling/semantics that would change the layout
      role="status"
      aria-live="polite"
    >
      <Loader2 className="w-10 h-10 animate-spin text-[var(--tint)]" aria-hidden="true" />
      <div className="text-center space-y-1">
        <p className="font-display text-lg tracking-tight">{t('setup.linking.waitingTitle')}</p>
        <p className="font-serif text-[15px] text-muted-foreground leading-relaxed max-w-xs">
          {t('setup.linking.waitingDescription')}
        </p>
      </div>
      {verificationCode && (
        <div className="rounded-md border border-border bg-muted/50 px-6 py-3 text-center space-y-1">
          <p className="text-xs font-semibold tracking-widest uppercase text-muted-foreground">
            {t('setup.linking.verificationCode')}
          </p>
          <p className="font-mono text-2xl tracking-[0.3em] font-semibold text-[var(--tint)]">
            {formatSasCode(verificationCode)}
          </p>
          <p className="text-xs text-muted-foreground">{t('setup.linking.confirmCode')}</p>
        </div>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={cancel}
        className="gap-1.5 text-muted-foreground mt-2"
      >
        <X className="w-3.5 h-3.5" />
        {tCommon('button.cancel')}
      </Button>
    </div>
  )
}
