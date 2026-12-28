import { Fragment, useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import type {
  FoldAgentChoice,
  FoldAgentStatus,
  FoldLastRun,
  FoldPauseReason
} from '@memry/contracts/note-fold'
import { settingsService } from '@/services/settings-service'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { SettingRow, ACCENT_SWITCH } from '@/components/settings/settings-primitives'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { commands, events } from '../../../../generated/bindings'

const log = createLogger('Page:Settings:AI')

interface SummarizeLongNotesRowProps {
  checked: boolean
  onSaved: (value: boolean) => void
  /** Changes when the default agent updates in Providers; re-reads the resolved agent status. */
  agent: FoldAgentChoice
  /** Switches the AI settings to the Providers tab. */
  onOpenProviders: () => void
  /** Changes when the user may have connected an agent (the active AI tab); re-reads the status. */
  refreshKey: string
}

function pauseStatusKey(reason: FoldPauseReason | null | undefined): string {
  if (reason === 'rate_limit') return 'ai.summarizeLongNotes.pausedRateLimit'
  if (reason === 'budget') return 'ai.summarizeLongNotes.pausedBudget'
  return 'ai.summarizeLongNotes.pausedFailures'
}

export function SummarizeLongNotesRow({
  checked,
  onSaved,
  agent,
  onOpenProviders,
  refreshKey
}: SummarizeLongNotesRowProps) {
  const { t } = useT('settings')
  const [lastRun, setLastRun] = useState<FoldLastRun | null>(null)
  const [agentStatus, setAgentStatus] = useState<FoldAgentStatus | null>(null)

  const refreshAgentStatus = useCallback(async () => {
    try {
      setAgentStatus(await commands.foldGetAgentStatus())
    } catch (error) {
      log.error('Failed to read the fold agent status', error)
    }
  }, [])

  useEffect(() => {
    if (!checked) return
    // oxlint-disable-next-line react/set-state-in-effect -- loads from the main process over IPC on mount; the effect synchronizes with that external system
    void refreshAgentStatus()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- agent and refreshKey are intentional re-run triggers for re-reading the resolved backend status
  }, [checked, agent, refreshKey, refreshAgentStatus])

  const refreshLastRun = useCallback(async () => {
    try {
      const run = await commands.foldGetLastRun()
      setLastRun(run)
    } catch (error) {
      log.error('Failed to read the last fold run', error)
    }
  }, [])

  useEffect(() => {
    if (!checked) return undefined
    // oxlint-disable-next-line react/set-state-in-effect -- loads from the main process over IPC on mount; the effect synchronizes with that external system
    void refreshLastRun()
    let active = true
    const registered = events.noteFoldUpdatedEvent.listen(() => {
      if (active) void refreshLastRun()
    })
    void registered.catch((error: unknown) => log.warn('Fold update subscription failed', error))
    return () => {
      active = false
      // A subscription that failed was logged when it failed; there is nothing to undo.
      void registered
        .then(
          (unlisten) => unlisten(),
          () => undefined
        )
        .catch((error: unknown) => log.warn('Unsubscribing from fold updates failed', error))
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- agent and refreshKey intentionally trigger re-reading lastRun after provider changes even when no notes are open
  }, [checked, agent, refreshKey, refreshLastRun])

  const handleRetry = useCallback(async () => {
    try {
      await commands.foldRetry(null)
      await refreshLastRun()
    } catch (error) {
      toast.error(extractErrorMessage(error, t('ai.summarizeLongNotes.retryError')))
    }
  }, [refreshLastRun, t])

  const handleChange = useCallback(
    async (summarizeLongNotes: boolean) => {
      try {
        const result = await settingsService.setAISettings({ summarizeLongNotes })
        if (result.success) {
          onSaved(summarizeLongNotes)
        } else {
          toast.error(extractErrorMessage(result.error, t('ai.summarizeLongNotes.error')))
        }
      } catch (error) {
        toast.error(extractErrorMessage(error, t('ai.summarizeLongNotes.error')))
      }
    },
    [onSaved, t]
  )

  const showAction = checked && (lastRun?.status === 'failed' || lastRun?.status === 'paused')
  const pauseDetail =
    checked && lastRun?.status === 'paused' && lastRun.pauseReason === 'rate_limit'
      ? lastRun.pauseDetail
      : null
  const actionStatusText =
    lastRun?.status === 'paused'
      ? t(pauseStatusKey(lastRun.pauseReason))
      : t('ai.summarizeLongNotes.failed')
  const actionButtonText =
    lastRun?.status === 'paused'
      ? t('ai.summarizeLongNotes.resume')
      : t('ai.summarizeLongNotes.retry')

  return (
    <Fragment>
      <SettingRow
        label={t('ai.summarizeLongNotes.label')}
        description={t('ai.summarizeLongNotes.description')}
      >
        <div className="flex items-center">
          {showAction && (
            <span className="me-3 text-xs text-text-secondary" title={pauseDetail ?? undefined}>
              {actionStatusText}{' '}
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => void handleRetry()}
              >
                {actionButtonText}
              </Button>
            </span>
          )}
          <Switch
            checked={checked}
            onCheckedChange={(...args) => void handleChange(...args)}
            className={ACCENT_SWITCH}
            aria-label={t('ai.summarizeLongNotes.label')}
          />
        </div>
      </SettingRow>
      {pauseDetail && (
        <p data-testid="summarize-pause-detail" className="pb-2.5 text-xs/4 text-muted-foreground">
          {pauseDetail}
        </p>
      )}
      {checked && agentStatus && agentStatus.resolved === null && (
        <p className="pb-2.5 text-xs/4 text-muted-foreground">
          {t('ai.summarizeLongNotes.noAgent')}{' '}
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs/4"
            onClick={onOpenProviders}
          >
            {t('ai.summarizeLongNotes.openProviders')}
          </Button>
        </p>
      )}
    </Fragment>
  )
}
