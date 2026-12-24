import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface CopyableLinkProps {
  url: string
  label: string
  copyLabel: string
  copiedText: string
  copyFailedText: string
  /** More buttons beside Copy. */
  children?: React.ReactNode
}

/** A read-only link with a Copy button, for a page the browser did not open. */
export function CopyableLink({
  url,
  label,
  copyLabel,
  copiedText,
  copyFailedText,
  children
}: CopyableLinkProps) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(url)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return (
    <>
      <Input
        aria-label={label}
        dir="ltr"
        readOnly
        value={url}
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => {
            void copyLink()
          }}
        >
          {copyLabel}
        </Button>
        {children}
      </div>
      {copyStatus === 'copied' && (
        <output className="block text-xs text-muted-foreground">{copiedText}</output>
      )}
      {copyStatus === 'failed' && (
        <p className="text-xs text-destructive" role="alert">
          {copyFailedText}
        </p>
      )}
    </>
  )
}
