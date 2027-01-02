import { useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { useVault } from '@/hooks/use-vault'
import { vaultService } from '@/services/vault-service'
import { useAuth } from '@/contexts/auth-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AlertTriangle, KeyRound } from '@/lib/icons'
import { createLogger } from '@/lib/logger'
import { commands, type ResetView } from '../../../../generated/bindings'

const log = createLogger('CloudResetFlow')

type InitialStatus = ResetView | { state: 'unconfirmed'; warning: string }

type Step =
  | InitialStatus
  | { state: 'unavailable' }
  | { state: 'review' }
  | { state: 'code'; challengeId: string }
  | { state: 'confirm'; challengeId: string; code: string }
  | { state: 'canceled' }

interface Props {
  initialStatus?: InitialStatus
  canCreateVault?: boolean
  onBack: () => void
  onLink?: () => void
  onOffline: () => void
}

export function CloudResetFlow({
  onBack,
  onLink,
  onOffline,
  canCreateVault = false,
  initialStatus
}: Props): React.JSX.Element {
  const { t } = useT('settings')
  const { t: common } = useT('common')
  const { resetAuthState } = useAuth()
  const { downloadVault } = useVault()
  const [current, setStep] = useState<Step>(initialStatus ?? { state: 'none' })
  // The recovery panel has no verified key, even if the server is ready for a first vault.
  const step: Step = !initialStatus && current.state === 'needsVault' ? { state: 'none' } : current
  const [busy, setBusy] = useState(!initialStatus)
  const [error, setError] = useState('')
  const [canSignIn, setCanSignIn] = useState(false)
  const [input, setInput] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (initialStatus) return undefined
    let active = true
    void commands
      .cloudResetStatus()
      .then((status) => {
        if (active) setStep(status)
      })
      .catch(() => {
        if (active) setStep({ state: 'unavailable' })
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [initialStatus])

  useEffect(() => {
    if (step.state !== 'scheduled') return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [step.state])

  async function run(action: () => Promise<Step>, message?: string) {
    setError('')
    setCanSignIn(false)
    setBusy(true)
    try {
      setStep(await action())
      setInput('')
    } catch {
      let reconnect = false
      if (step.state === 'scheduled' || step.state === 'deleting') {
        try {
          reconnect = !(await commands.accountGetInfo()).signedIn
        } catch (cause) {
          log.warn('Could not determine whether the device can sign in again', cause)
        }
      }
      setCanSignIn(reconnect)
      setError(
        message ?? t(reconnect ? 'setup.cloudReset.checkError' : 'setup.cloudReset.statusError')
      )
    } finally {
      setBusy(false)
    }
  }

  function sendCode() {
    void run(
      async () => ({ state: 'code', challengeId: await commands.requestCloudResetCode() }),
      t('setup.cloudReset.sendError')
    )
  }

  function screen(title: string, detail: string, children: React.ReactNode) {
    const Icon = step.state === 'review' || step.state === 'confirm' ? AlertTriangle : KeyRound
    return (
      <div className="flex flex-col gap-5 text-start">
        <Icon className="size-7 text-[var(--tint)]" aria-hidden="true" />
        <div className="space-y-2">
          <h3 className="text-xl font-semibold tracking-tight">{title}</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">{detail}</p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
          {children}
        </fieldset>
        {!initialStatus && (
          <Button variant="ghost" disabled={busy} onClick={onBack}>
            {t('setup.cloudReset.back')}
          </Button>
        )}
      </div>
    )
  }

  function statusActions() {
    return (
      <>
        <Button onClick={() => void run(commands.cloudResetStatus)}>
          {t('setup.cloudReset.check')}
        </Button>
        {canSignIn && <Button onClick={resetAuthState}>{t('setup.steps.signIn')}</Button>}
      </>
    )
  }

  switch (step.state) {
    case 'unconfirmed':
      return (
        <div className="flex flex-col gap-4 text-start">
          <p role="alert" className="text-sm text-destructive">
            {step.warning}
          </p>
          {error && <p className="text-sm">{error}</p>}
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const status = await commands.cloudResetStatus()
                return status.state === 'none' ? { state: 'canceled' } : status
              }, t('setup.cloudReset.checkError'))
            }
          >
            {t('setup.cloudReset.check')}
          </Button>
        </div>
      )
    case 'unavailable':
      return screen(
        t('setup.cloudReset.optionsTitle'),
        t('setup.cloudReset.statusError'),
        <>
          <Button
            onClick={() => void run(commands.cloudResetStatus, t('setup.cloudReset.checkError'))}
          >
            {t('setup.cloudReset.check')}
          </Button>
          <Button variant="ghost" onClick={onOffline}>
            {t('setup.cloudReset.offline')}
          </Button>
        </>
      )
    case 'none':
      return screen(
        t('setup.cloudReset.optionsTitle'),
        t('setup.cloudReset.optionsDetail'),
        <>
          {onLink && <Button onClick={onLink}>{t('setup.cloudReset.link')}</Button>}
          <Button variant="outline" onClick={() => setStep({ state: 'review' })}>
            {t('setup.cloudReset.review')}
          </Button>
          <Button variant="ghost" onClick={onOffline}>
            {t('setup.cloudReset.offline')}
          </Button>
        </>
      )
    case 'review':
      return screen(
        t('setup.cloudReset.reviewTitle'),
        t('setup.cloudReset.reviewDetail'),
        <>
          <p className="rounded-xl border p-4 text-sm">{t('setup.cloudReset.keep')}</p>
          <Button onClick={sendCode}>{t('setup.cloudReset.send')}</Button>
        </>
      )
    case 'code':
      return screen(
        t('setup.cloudReset.codeTitle'),
        t('setup.cloudReset.codeDetail'),
        <>
          <Input
            aria-label={t('setup.cloudReset.codeLabel')}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={input}
            onChange={(event) => setInput(event.target.value.replace(/\D/g, ''))}
          />
          <Button
            disabled={input.length !== 6}
            onClick={() => {
              setStep({ state: 'confirm', challengeId: step.challengeId, code: input })
              setInput('')
            }}
          >
            {t('setup.cloudReset.next')}
          </Button>
          <Button variant="outline" onClick={sendCode}>
            {t('setup.cloudReset.resend')}
          </Button>
        </>
      )
    case 'confirm':
      return screen(
        t('setup.cloudReset.confirmTitle'),
        t('setup.cloudReset.confirmDetail'),
        <>
          <Input
            aria-label={t('setup.cloudReset.confirmLabel')}
            autoComplete="off"
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
          <Button
            variant="destructive"
            disabled={input !== 'RESET'}
            onClick={() =>
              void run(
                () => commands.scheduleCloudReset(step.challengeId, step.code, input),
                t('setup.cloudReset.confirmError')
              )
            }
          >
            {t('setup.cloudReset.schedule')}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setStep({ state: 'code', challengeId: step.challengeId })
              setInput('')
              setError('')
            }}
          >
            {t('setup.cloudReset.change')}
          </Button>
        </>
      )
    case 'scheduled': {
      const seconds = Math.max(0, Math.ceil((step.deleteAt * 1000 - now) / 1000))
      return screen(
        t('setup.cloudReset.scheduled'),
        t('setup.cloudReset.deadline', {
          deadline: new Date(step.deleteAt * 1000).toLocaleString()
        }),
        <>
          <div role="timer" className="font-mono text-3xl tabular-nums">
            {[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
              .map((part) => String(part).padStart(2, '0'))
              .join(':')}
          </div>
          <Button
            onClick={() =>
              void run(async () => {
                const status = await commands.cancelCloudReset(step.requestId)
                if (status.state === 'scheduled') setError(t('setup.cloudReset.cancelError'))
                return status.state === 'none' ? { state: 'canceled' } : status
              }, t('setup.cloudReset.cancelError'))
            }
          >
            {t('setup.cloudReset.cancel')}
          </Button>
          {seconds === 0 && statusActions()}
        </>
      )
    }
    case 'canceled':
      return screen(
        t('setup.cloudReset.canceled'),
        t('setup.cloudReset.canceledDetail'),
        onLink && <Button onClick={onLink}>{t('setup.cloudReset.link')}</Button>
      )
    case 'deleting':
      return screen(
        t('setup.cloudReset.progress'),
        t('setup.cloudReset.progressDetail'),
        statusActions()
      )
    case 'needsVault':
      if (!canCreateVault) {
        return screen(t('setup.cloudReset.complete'), t('setup.cloudReset.completeDetail'), null)
      }
      return screen(
        t('setup.cloudReset.complete'),
        common('phaseF.componentsVaultOnboarding.flow.createSubtitle'),
        <Button
          onClick={() =>
            void run(async () => {
              const id = await commands.createFreshVault()
              const vault = (await vaultService.listAccount()).find(
                (entry) => entry.vaultUuid === id
              )
              if (!vault || !(await downloadVault(vault)).success) {
                throw new Error('The new vault could not be opened')
              }
              onBack()
              return { state: 'none' }
            }, t('phaseI.errors.failedToSwitchVault'))
          }
        >
          {common('phaseF.componentsVaultOnboarding.createNewVault')}
        </Button>
      )
    case 'completed':
      return screen(
        t('setup.cloudReset.complete'),
        t('setup.cloudReset.completeDetail'),
        <Button onClick={resetAuthState}>{t('setup.cloudReset.start')}</Button>
      )
    default:
      throw new Error(`Unexpected cloud reset step: ${String(step satisfies never)}`)
  }
}
