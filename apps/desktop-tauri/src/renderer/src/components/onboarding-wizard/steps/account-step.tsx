import { useEffect, useRef } from 'react'
import { useT } from '@memry/i18n/renderer'
import { useAuth } from '@/contexts/auth-context'
import { Loader2 } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { SetupWizard } from '@/pages/settings/setup-wizard'
import type { PlanId } from '../wizard-model'
import { useDeviceLabel } from '../wizard-ui'
import type { StepProps } from './basic-steps'

const PLANS: readonly PlanId[] = ['plus', 'pro', 'believer']

function toPlanId(plan: string | null | undefined): PlanId | null {
  return PLANS.find((id) => id === plan) ?? null
}

/**
 * Sign-in, code, recovery phrase and device unlock all run through the same
 * SetupWizard Settings uses. This step decides where the user goes after:
 * - Free new sign-in (`not-required`): continues to `plan`.
 * - Paid unconfigured sign-in (`setup-needed`): skips `plan` and opens `recovery`.
 * - Existing configured account (`linking-choice` / `recovery-input` or known device `ready`):
 *   reroutes to the returning path (`vault`).
 */
export function AccountStep({ state, dispatch }: StepProps): React.JSX.Element {
  const { t } = useT('common')
  const device = useDeviceLabel()
  const auth = useAuth()
  const { status, wizardStep, encryptionState, billingPlan } = auth.state
  // Legacy confirmation path: a device that ran `recovery-display` inside SetupWizard.
  const createdAccount = useRef(false)
  // oxlint-disable-next-line react/refs -- idempotent latch of a flag derived from this render's auth step; never reset
  if (wizardStep === 'recovery-display') createdAccount.current = true
  // Already signed in on arrival (an empty account starting a vault): nothing to reroute.
  const signedInHere = useRef(status !== 'authenticated')
  const routedRef = useRef(false)

  const rerouted = useRef(false)
  const existingAccount =
    state.path === 'new' && (wizardStep === 'linking-choice' || wizardStep === 'recovery-input')

  useEffect(() => {
    if (!existingAccount) return
    rerouted.current = true
    dispatch({ type: 'reroute-to-returning' })
  }, [existingAccount, dispatch])

  useEffect(() => {
    if (status !== 'authenticated' || routedRef.current) return
    routedRef.current = true

    if (state.path === 'returning') {
      dispatch({ type: 'next' })
      return
    }

    if (encryptionState === 'setup-needed') {
      const paidPlan = toPlanId(billingPlan)
      // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-data-to-parent -- sign-in finishes inside AuthContext, not in an event AccountStep owns; forward the resolved paid plan once on authentication
      dispatch({
        type: 'update',
        patch: { ...(paidPlan ? { paidPlan } : {}), needsRecovery: true }
      })
      dispatch({ type: 'goto', step: 'recovery' })
      return
    }

    if (encryptionState === 'not-required') {
      dispatch({ type: 'next' })
      return
    }

    if (
      signedInHere.current &&
      !createdAccount.current &&
      (encryptionState === 'ready' || encryptionState === 'unlock-needed')
    ) {
      // Signed in on a device this configured account already knows: route to its vaults.
      dispatch({ type: 'reroute-to-returning' })
      dispatch({ type: 'next' })
      return
    }

    dispatch({ type: 'next' })
  }, [status, state.path, encryptionState, billingPlan, dispatch])

  return (
    <div
      className={cn(
        'flex w-full flex-col pt-8',
        // The phrase grid and the three word fields are laid out wide, like the design.
        wizardStep === 'recovery-display' ||
          wizardStep === 'recovery-confirm' ||
          wizardStep === 'recovery-input'
          ? 'max-w-[600px]'
          : 'max-w-[420px]'
      )}
    >
      {/* oxlint-disable-next-line react/refs -- set in an effect right before a dispatch that re-renders; display only */}
      {rerouted.current && status !== 'authenticated' && (
        <p className="pb-5 text-center text-[13px] leading-[19px] text-text-secondary">
          {t('onboardingWizard.account.existingAccount', { device })}
        </p>
      )}
      {status === 'checking' || status === 'idle' ? (
        <div className="flex justify-center py-10">
          <Loader2 className="size-4 animate-spin text-text-tertiary motion-reduce:animate-none" />
        </div>
      ) : (
        <SetupWizard showProgress={false} />
      )}
    </div>
  )
}
