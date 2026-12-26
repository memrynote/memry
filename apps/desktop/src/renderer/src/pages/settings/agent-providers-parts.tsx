import { useState } from 'react'
import type { AgentBackendStatus } from '@memry/contracts/ipc-agent'
import { useT } from '@memry/i18n/renderer'

import { commands } from '../../../../generated/bindings'
import { invokeWhenAgentReady } from '@/agent-chat/agent-runtime-ready'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { SettingsGroup, SettingRow } from '@/components/settings/settings-primitives'
import { extractErrorMessage } from '@/lib/ipc-error'
import { trackTelemetry } from '@/lib/telemetry'
import { cn } from '@/lib/utils'

export const QUIET_ACTION =
  'shrink-0 rounded-sm text-xs/4 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50'

export type StatusTone = 'ready' | 'pending' | 'warning' | 'off'

const STATUS_DOT_CLASS: Record<StatusTone, string> = {
  ready: 'bg-green-500',
  pending: 'bg-amber-500',
  warning: 'bg-amber-500',
  off: 'border border-muted-foreground/60'
}

export const STATUS_TEXT_CLASS: Record<StatusTone, string> = {
  ready: 'text-green-700 dark:text-green-400',
  pending: 'text-muted-foreground',
  warning: 'text-amber-700 dark:text-amber-400',
  off: 'text-muted-foreground'
}

export function cliStatusTone(cli: AgentBackendStatus | undefined): StatusTone {
  if (!cli) return 'off'
  if (cli.reason === 'agent_unavailable') return 'warning'
  if (cli.available) return 'ready'
  if (cli.version && cli.minimumRequired) return 'warning'
  return 'off'
}

export function StatusDot({ tone }: { tone: StatusTone }): React.JSX.Element {
  return (
    <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT_CLASS[tone])} />
  )
}

export function FieldRow({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-10 items-center justify-between gap-4 border-t border-border py-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-xs/4 text-foreground">{label}</span>
        {hint && <span className="text-[11px]/4 text-muted-foreground">{hint}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-3">{children}</div>
    </div>
  )
}

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
}): React.JSX.Element {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md bg-muted p-0.5">
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA radiogroup segmented control; a native radio input would change the visuals
            role="radio"
            aria-checked={active}
            onClick={() => {
              if (!active) onChange(option.value)
            }}
            className={cn(
              'rounded-[5px] px-2.5 py-1 text-xs/4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

type MemoryStatus =
  | { state: 'idle' | 'clearing' | 'cleared' }
  | { state: 'failed'; message: string }

export function AgentMemoryGroup(): React.JSX.Element {
  const { t } = useT('settings')
  const { t: tCommon } = useT('common')
  const [status, setStatus] = useState<MemoryStatus>({ state: 'idle' })
  const [confirming, setConfirming] = useState(false)

  const clearMemory = async (): Promise<void> => {
    setConfirming(false)
    setStatus({ state: 'clearing' })
    try {
      await invokeWhenAgentReady(() => commands.agentClearMemory())
      setStatus({ state: 'cleared' })
      void trackTelemetry('setting_changed', {
        surface: 'settings',
        action: 'changed',
        objectType: 'agent_memory_cleared'
      })
    } catch (error) {
      setStatus({
        state: 'failed',
        message: extractErrorMessage(error, t('agentProviders.memory.failed'))
      })
    }
  }

  const description =
    status.state === 'failed'
      ? status.message
      : status.state === 'cleared'
        ? t('agentProviders.memory.cleared')
        : t('agentProviders.memory.clearDescription')

  return (
    <SettingsGroup
      label={t('agentProviders.memory.group')}
      description={t('agentProviders.memory.description')}
    >
      <SettingRow label={t('agentProviders.memory.clear')} description={description}>
        <button
          type="button"
          className={cn(QUIET_ACTION, 'text-destructive hover:text-destructive')}
          aria-label={t('agentProviders.memory.clear')}
          onClick={() => setConfirming(true)}
          disabled={status.state === 'clearing'}
        >
          {t('agentProviders.memory.clearAction')}
        </button>
      </SettingRow>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('agentProviders.memory.confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('agentProviders.memory.confirmDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('button.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void clearMemory()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t('agentProviders.memory.clear')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsGroup>
  )
}
