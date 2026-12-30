import { lazyPage } from './lazy-page'

export const recoveryPhraseGuideRoute = {
  path: '/features/back-up-your-recovery-phrase',
  Component: lazyPage(
    () => import('@/pages/BackUpYourRecoveryPhrase'),
    'BackUpYourRecoveryPhrasePage'
  )
}
