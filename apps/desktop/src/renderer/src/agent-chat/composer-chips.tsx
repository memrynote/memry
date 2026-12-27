import type { ReactNode } from 'react'

import { useT } from '@memry/i18n/renderer'

import { formatBytes } from '@/lib/format'
import { FileText, Globe, Monitor, Paperclip, X } from '@/lib/icons'
import { cn } from '@/lib/utils'

import type { ComposerFiles } from './composer-files'

function Chip({
  icon,
  label,
  detail,
  granted = false,
  onRemove
}: {
  icon: ReactNode
  label: string
  detail?: string
  /** Access the turn gets beyond the vault, tinted so it stands out from attached content. */
  granted?: boolean
  onRemove: () => void
}): React.JSX.Element {
  const { t } = useT('common')
  return (
    <li
      className={cn(
        'inline-flex h-[26px] max-w-full items-center gap-1.5 rounded-[7px] ps-2 pe-1 text-xs text-foreground [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground',
        granted ? 'bg-tint/15 [&>svg]:text-foreground' : 'bg-accent'
      )}
    >
      {icon}
      <span className="min-w-0 truncate font-medium">{label}</span>
      {detail && <span className="shrink-0 tabular-nums text-muted-foreground">{detail}</span>}
      <button
        type="button"
        aria-label={t('agentChat.composer.removeAttachment', { label })}
        onClick={onRemove}
        className="inline-flex size-[18px] shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </li>
  )
}

interface ComposerChipsProps extends Pick<ComposerFiles, 'files'> {
  currentNote: string | null
  webSearch: boolean
  computerAccess: boolean
  onRemoveCurrentNote: () => void
  onRemoveFile: (id: string) => void
  onRemoveWebSearch: () => void
  onRemoveComputerAccess: () => void
}

/** Everything the next message carries besides its text, each removable in place. */
export function ComposerChips(props: ComposerChipsProps): React.JSX.Element | null {
  const { t } = useT('common')
  const { currentNote, files, webSearch, computerAccess } = props
  if (currentNote === null && files.length === 0 && !webSearch && !computerAccess) return null
  return (
    <ul className="flex flex-wrap gap-1.5" data-testid="agent-composer-chips">
      {currentNote !== null && (
        <Chip
          icon={<FileText aria-hidden="true" />}
          label={currentNote}
          onRemove={props.onRemoveCurrentNote}
        />
      )}
      {files.map((file) => (
        <Chip
          key={file.id}
          icon={<Paperclip aria-hidden="true" />}
          label={file.name}
          detail={formatBytes(file.bytes)}
          onRemove={() => props.onRemoveFile(file.id)}
        />
      ))}
      {webSearch && (
        <Chip
          granted
          icon={<Globe aria-hidden="true" />}
          label={t('agentChat.composer.webSearch.label')}
          onRemove={props.onRemoveWebSearch}
        />
      )}
      {computerAccess && (
        <Chip
          granted
          icon={<Monitor aria-hidden="true" />}
          label={t('agentChat.composer.access.computerAccess')}
          onRemove={props.onRemoveComputerAccess}
        />
      )}
    </ul>
  )
}
