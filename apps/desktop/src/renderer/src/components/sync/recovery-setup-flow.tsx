import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AlertCircle, Loader2, Lock } from '@/lib/icons'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { SETUP_CONFLICT, authService } from '@/services/auth-service'
import { commands } from '../../../../generated/bindings'
import { RecoveryPhraseDisplay } from './recovery-phrase-display'
import { RecoveryPhraseConfirm } from './recovery-phrase-confirm'

const log = createLogger('RecoverySetupFlow')

type FlowPhase = 'intro' | 'loading' | 'error' | 'display' | 'confirm'

export type RecoverySetupEntry =
  | {
      mode: 'auto'
      preparingLabel: string
      beginFailedFallback: string
      retryLabel: string
    }
  | {
      mode: 'intro'
      title: string
      description: string
      detail: string
      createLabel: string
      creatingLabel: string
      beginFailedFallback: string
    }

export interface RecoverySetupFlowProps {
  entry: RecoverySetupEntry
  completeFailedFallback: string
  retryLabel: string
  submittingLabel: string
  notNowLabel: string
  notNowUnderline?: boolean
  showNotNowOnConfirm?: boolean
  dialogStepLabels?: {
    displayTitle: string
    displayDescription: string
    confirmTitle: string
    confirmDescription: string
  }
  testIds?: {
    intro?: string
    create?: string
    display?: string
    confirm?: string
    retry?: string
    notNow?: string
  }
  onComplete: (deviceId: string) => void
  onConflict: () => void
  onDismiss: () => void
  onSubmittingChange?: (submitting: boolean) => void
}

/**
 * Shared delayed recovery-key setup flow used by both `EncryptionSetupModal` (Mode A)
 * and the first-run wizard's `RecoveryStep`. Owns phrase generation, display/confirm
 * transitions, 409 conflict handoff, transient completion retry, clipboard clearing,
 * and unmount cancellation so an abandoned phrase never stays in Rust memory.
 */
export function RecoverySetupFlow({
  entry,
  completeFailedFallback,
  retryLabel,
  submittingLabel,
  notNowLabel,
  notNowUnderline = false,
  showNotNowOnConfirm = false,
  dialogStepLabels,
  testIds,
  onComplete,
  onConflict,
  onDismiss,
  onSubmittingChange
}: RecoverySetupFlowProps): React.JSX.Element {
  const [phase, setPhase] = useState<FlowPhase>(entry.mode === 'auto' ? 'loading' : 'intro')
  const [phrase, setPhrase] = useState<string | null>(null)
  const [isBeginning, setIsBeginning] = useState(false)
  const [beginError, setBeginError] = useState<string | null>(null)
  const [isCompleting, setIsCompleting] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const hasPendingSetupRef = useRef(false)

  const begin = useCallback(async () => {
    setIsBeginning(true)
    setBeginError(null)
    if (entry.mode === 'auto') setPhase('loading')
    onSubmittingChange?.(true)
    try {
      const result = await authService.beginEncryptionSetup()
      if (!mountedRef.current) {
        if (result.success) void authService.cancelEncryptionSetup().catch(() => {})
        return
      }
      if (!result.success) {
        setBeginError(extractErrorMessage(result.error, entry.beginFailedFallback))
        if (entry.mode === 'auto') setPhase('error')
        return
      }
      hasPendingSetupRef.current = true
      setPhrase(result.phrase)
      setPhase('display')
    } catch (error: unknown) {
      if (!mountedRef.current) return
      setBeginError(extractErrorMessage(error, entry.beginFailedFallback))
      if (entry.mode === 'auto') setPhase('error')
    } finally {
      if (mountedRef.current) {
        setIsBeginning(false)
        onSubmittingChange?.(false)
      }
    }
  }, [entry.beginFailedFallback, entry.mode, onSubmittingChange])

  const entryMode = entry.mode
  const beginFailedFallback = entry.beginFailedFallback

  useEffect(() => {
    mountedRef.current = true
    if (entryMode === 'auto') {
      void authService
        .beginEncryptionSetup()
        .then((result) => {
          if (!mountedRef.current) {
            if (result.success) void authService.cancelEncryptionSetup().catch(() => {})
            return
          }
          if (!result.success) {
            setBeginError(result.error || beginFailedFallback)
            setPhase('error')
            return
          }
          hasPendingSetupRef.current = true
          setPhrase(result.phrase)
          setPhase('display')
        })
        .catch((error: unknown) => {
          if (!mountedRef.current) return
          setBeginError(extractErrorMessage(error, beginFailedFallback))
          setPhase('error')
        })
    }

    return () => {
      mountedRef.current = false
      if (hasPendingSetupRef.current) {
        hasPendingSetupRef.current = false
        void authService.cancelEncryptionSetup().catch(() => {})
      }
    }
  }, [entryMode, beginFailedFallback])

  useEffect(() => {
    return () => {
      onSubmittingChange?.(false)
    }
  }, [onSubmittingChange])

  const handleDismiss = useCallback(() => {
    hasPendingSetupRef.current = false
    onDismiss()
  }, [onDismiss])

  const handleComplete = useCallback(async () => {
    if (isCompleting) return
    setIsCompleting(true)
    setConfirmError(null)
    onSubmittingChange?.(true)
    try {
      const result = await authService.completeEncryptionSetup()
      if (!mountedRef.current) return
      if (!result.success) {
        if (result.errorCode === SETUP_CONFLICT) {
          hasPendingSetupRef.current = false
          setPhrase(null)
          void authService.cancelEncryptionSetup().catch(() => {})
          onConflict()
          return
        }
        setConfirmError(extractErrorMessage(result.error, completeFailedFallback))
        return
      }
      hasPendingSetupRef.current = false
      commands
        .clipboardClearSensitive()
        .catch((error: unknown) => log.warn('the recovery phrase was not cleared', error))
      setPhrase(null)
      onComplete(result.deviceId)
    } catch (error: unknown) {
      if (!mountedRef.current) return
      setConfirmError(extractErrorMessage(error, completeFailedFallback))
    } finally {
      if (mountedRef.current) {
        setIsCompleting(false)
        onSubmittingChange?.(false)
      }
    }
  }, [completeFailedFallback, isCompleting, onComplete, onConflict, onSubmittingChange])

  const notNowClass = notNowUnderline
    ? 'mt-1 rounded-sm text-[13px] font-medium text-text-secondary dark:text-text-tertiary underline decoration-border underline-offset-[3px] transition-colors hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
    : 'mt-1 rounded-sm text-[13px] font-medium text-text-secondary transition-colors hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

  if (phase === 'intro' && entry.mode === 'intro') {
    return (
      <div data-testid={testIds?.intro} className="flex flex-col items-center gap-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
          <Lock className="size-6" aria-hidden="true" />
        </div>

        <div className="flex max-w-[480px] flex-col items-center gap-2.5">
          <DialogTitle className="font-serif text-[28px] font-medium leading-[34px] tracking-[-0.015em] text-foreground text-balance">
            {entry.title}
          </DialogTitle>
          <DialogDescription className="text-sm leading-[21px] text-text-secondary text-balance">
            {entry.description}
          </DialogDescription>
          <p className="text-[13px] leading-[19px] text-text-secondary text-balance">
            {entry.detail}
          </p>
        </div>

        {beginError && (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            {beginError}
          </p>
        )}

        <div className="flex flex-col items-center gap-3 pt-1">
          <Button
            data-testid={testIds?.create}
            disabled={isBeginning}
            aria-busy={isBeginning}
            onClick={() => void begin()}
            className="h-[38px] min-w-[200px] px-5 text-sm font-semibold shadow-none"
          >
            {isBeginning ? (
              <>
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                {entry.creatingLabel}
              </>
            ) : (
              entry.createLabel
            )}
          </Button>
          <button
            type="button"
            data-testid={testIds?.notNow}
            disabled={isBeginning}
            onClick={handleDismiss}
            className={notNowClass}
          >
            {notNowLabel}
          </button>
        </div>
      </div>
    )
  }

  if (phase === 'loading' && entry.mode === 'auto') {
    return (
      <output className="flex flex-col items-center gap-3 py-12 text-center" aria-live="polite">
        <Loader2
          className="size-5 animate-spin text-text-tertiary motion-reduce:animate-none"
          aria-hidden="true"
        />
        <p className="text-sm text-text-secondary">{entry.preparingLabel}</p>
      </output>
    )
  }

  if (phase === 'error' && entry.mode === 'auto') {
    return (
      <div className="flex max-w-[420px] flex-col items-center gap-4 py-10 text-center">
        <AlertCircle className="size-6 text-destructive" aria-hidden="true" />
        <p role="alert" className="text-sm text-destructive">
          {beginError || entry.beginFailedFallback}
        </p>
        <div className="flex flex-col items-center gap-3">
          <Button
            onClick={() => void begin()}
            disabled={isBeginning}
            className="h-[38px] px-5 text-sm font-semibold"
          >
            {entry.retryLabel}
          </Button>
          <button
            type="button"
            data-testid={testIds?.notNow}
            disabled={isBeginning}
            onClick={handleDismiss}
            className={notNowClass}
          >
            {notNowLabel}
          </button>
        </div>
      </div>
    )
  }

  if (phase === 'display' && phrase) {
    return (
      <div data-testid={testIds?.display} className="flex w-full flex-col items-center gap-4">
        {dialogStepLabels && (
          <>
            <DialogTitle className="sr-only">{dialogStepLabels.displayTitle}</DialogTitle>
            <DialogDescription className="sr-only">
              {dialogStepLabels.displayDescription}
            </DialogDescription>
          </>
        )}
        <RecoveryPhraseDisplay phrase={phrase} onContinue={() => setPhase('confirm')} />
        <button
          type="button"
          data-testid={testIds?.notNow}
          onClick={handleDismiss}
          className={notNowClass}
        >
          {notNowLabel}
        </button>
      </div>
    )
  }

  if (phase === 'confirm' && phrase) {
    return (
      <div data-testid={testIds?.confirm} className="flex w-full flex-col items-center gap-4">
        {dialogStepLabels && (
          <>
            <DialogTitle className="sr-only">{dialogStepLabels.confirmTitle}</DialogTitle>
            <DialogDescription className="sr-only">
              {dialogStepLabels.confirmDescription}
            </DialogDescription>
          </>
        )}
        <RecoveryPhraseConfirm
          phrase={phrase}
          onConfirmed={() => void handleComplete()}
          onBack={() => {
            setConfirmError(null)
            setPhase('display')
          }}
          isSubmitting={isCompleting}
          submittingLabel={submittingLabel}
        />
        {confirmError && (
          <div
            role="alert"
            className="flex w-full max-w-[460px] flex-col items-center gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-center"
          >
            <p className="text-xs leading-[18px] text-destructive">{confirmError}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={testIds?.retry}
              disabled={isCompleting}
              onClick={() => void handleComplete()}
              className="h-7 px-3 text-xs"
            >
              {retryLabel}
            </Button>
          </div>
        )}
        {showNotNowOnConfirm && !isCompleting && (
          <button
            type="button"
            data-testid={testIds?.notNow}
            onClick={handleDismiss}
            className={notNowClass}
          >
            {notNowLabel}
          </button>
        )}
      </div>
    )
  }

  return <></>
}
