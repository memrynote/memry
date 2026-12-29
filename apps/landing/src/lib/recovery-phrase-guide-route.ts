import { lazyPage } from '@/lib/lazy-page'

export const recoveryPhraseGuideRoute = {
  path: '/features/recover-access-with-your-recovery-phrase',
  Component: lazyPage(
    () => import('@/pages/RecoverAccessWithYourRecoveryPhrase'),
    'RecoverAccessWithYourRecoveryPhrasePage'
  )
}
