import { useState } from 'react'
import type { InitOAuthResult } from '@memry/contracts/ipc-auth'
import { useT } from '@memry/i18n/renderer'
import { Button } from '@/components/ui/button'
import { CopyableLink } from '@/components/copyable-link'

interface OAuthBrowserRecoveryProps {
  session: InitOAuthResult
  onRetry: () => Promise<void>
  onCancel: () => void
}

export function OAuthBrowserRecovery({ session, onRetry, onCancel }: OAuthBrowserRecoveryProps) {
  const { t } = useT('settings')
  const [isRetrying, setIsRetrying] = useState(false)

  async function retryBrowser(): Promise<void> {
    setIsRetrying(true)
    try {
      await onRetry()
    } finally {
      setIsRetrying(false)
    }
  }

  return (
    <div className="space-y-3 text-start">
      <output className="block text-sm text-foreground">
        {t(session.browserOpened ? 'setup.oauth.waiting' : 'setup.oauth.browserUnavailable')}
      </output>
      <p className="text-xs text-muted-foreground">{t('setup.oauth.manualInstructions')}</p>
      <CopyableLink
        url={session.authorizationUrl}
        label={t('setup.oauth.linkLabel')}
        copyLabel={t('setup.oauth.copyLink')}
        copiedText={t('setup.oauth.copied')}
        copyFailedText={t('setup.oauth.copyFailed')}
      >
        <Button
          variant="outline"
          disabled={isRetrying}
          onClick={() => {
            void retryBrowser()
          }}
        >
          {t('setup.oauth.retryBrowser')}
        </Button>
      </CopyableLink>
      <Button variant="ghost" onClick={onCancel}>
        {t('setup.oauth.cancel')}
      </Button>
    </div>
  )
}
