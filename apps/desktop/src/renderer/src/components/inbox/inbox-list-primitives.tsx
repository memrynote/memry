import { useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import {
  Link2,
  FileText,
  Image,
  Mic,
  Scissors,
  FilePdf,
  Share2,
  Loader2,
  AlertCircle,
  RotateCcw,
  Bell,
  Video
} from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { toWebviewUrl } from '@/lib/memry-file-url'
import type { InboxItemListItem, InboxItemType } from '@/types'

type InboxItem = InboxItemListItem

const TYPE_ICON_COLORS: Record<string, string> = {
  link: 'text-indigo-500 dark:text-indigo-400',
  voice: 'text-amber-500 dark:text-amber-400',
  image: 'text-emerald-500 dark:text-emerald-400',
  clip: 'text-purple-400 dark:text-purple-300',
  note: 'text-muted-foreground/60',
  pdf: 'text-red-500 dark:text-red-400',
  social: 'text-sky-400 dark:text-sky-300',
  video: 'text-sky-500 dark:text-sky-400',
  reminder: 'text-amber-500 dark:text-amber-400'
}

interface TypeIconProps {
  type: InboxItemType
  transcriptionStatus?: string | null
}

export const TypeIcon = ({ type, transcriptionStatus }: TypeIconProps): React.JSX.Element => {
  const iconSize = 'w-3.5 h-3.5'

  if (type === 'voice') {
    if (transcriptionStatus === 'pending' || transcriptionStatus === 'processing') {
      return (
        <Loader2
          className={cn(iconSize, 'text-amber-500 dark:text-amber-400 animate-spin')}
          aria-hidden="true"
        />
      )
    }
    if (transcriptionStatus === 'failed') {
      return (
        <AlertCircle
          className={cn(iconSize, 'text-red-500 dark:text-red-400')}
          aria-hidden="true"
        />
      )
    }
    return <Mic className={cn(iconSize, TYPE_ICON_COLORS.voice)} aria-hidden="true" />
  }

  if (type === 'reminder') {
    return <Bell className={cn(iconSize, TYPE_ICON_COLORS.reminder)} aria-hidden="true" />
  }

  const color = TYPE_ICON_COLORS[type] || TYPE_ICON_COLORS.note

  switch (type) {
    case 'link':
      return <Link2 className={cn(iconSize, color)} aria-hidden="true" />
    case 'note':
      return <FileText className={cn(iconSize, color)} aria-hidden="true" />
    case 'image':
      return <Image className={cn(iconSize, color)} aria-hidden="true" />
    case 'clip':
      return <Scissors className={cn(iconSize, color)} aria-hidden="true" />
    case 'pdf':
      return <FilePdf className={cn(iconSize, color)} aria-hidden="true" />
    case 'social':
      return <Share2 className={cn(iconSize, color)} aria-hidden="true" />
    case 'video':
      return <Video className={cn(iconSize, color)} aria-hidden="true" />
    default:
      return <FileText className={cn(iconSize, TYPE_ICON_COLORS.note)} aria-hidden="true" />
  }
}

interface TranscriptionStatusProps {
  item: InboxItem
  onRetry?: (itemId: string) => void
}

export const TranscriptionStatus = ({
  item,
  onRetry
}: TranscriptionStatusProps): React.JSX.Element | null => {
  const { t } = useT('inbox')

  if (item.type !== 'voice') return null

  const status = item.transcriptionStatus

  if (status === 'complete' && item.transcription) {
    const truncated =
      item.transcription.length > 60
        ? item.transcription.substring(0, 60) + '...'
        : item.transcription
    return (
      <span className="text-xs text-muted-foreground/60 italic truncate max-w-[200px]">
        "{truncated}"
      </span>
    )
  }

  if (status === 'pending' || status === 'processing') {
    return (
      <span className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-500">
        <Loader2 className="w-3 h-3 animate-spin" />
        <span>{t('list.transcribing')}</span>
      </span>
    )
  }

  if (status === 'failed') {
    return (
      <span className="flex items-center gap-1.5 text-xs text-destructive/70">
        <AlertCircle className="w-3 h-3" />
        <span>{t('list.transcriptionFailed')}</span>
        {onRetry && (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-xs hover:text-amber-600"
            onClick={(e) => {
              e.stopPropagation()
              onRetry(item.id)
            }}
          >
            <RotateCcw className="w-3 h-3 me-1" />
            {t('list.retryTranscription')}
          </Button>
        )}
      </span>
    )
  }

  return null
}

const ThumbnailImage = ({ thumbnailUrl }: { thumbnailUrl: string }): React.JSX.Element | null => {
  const [imageError, setImageError] = useState(false)

  if (imageError) return null

  return (
    <div className="w-9 h-9 rounded-md overflow-hidden bg-muted shrink-0 ring-1 ring-border/50">
      <img
        src={toWebviewUrl(thumbnailUrl)}
        alt=""
        className="w-full h-full object-cover"
        onError={() => setImageError(true)}
        loading="lazy"
      />
    </div>
  )
}

export const ItemThumbnail = ({ item }: { item: InboxItem }): React.JSX.Element | null => {
  if (item.type !== 'image' || !item.thumbnailUrl) {
    return null
  }

  return <ThumbnailImage key={item.thumbnailUrl} thumbnailUrl={item.thumbnailUrl} />
}
