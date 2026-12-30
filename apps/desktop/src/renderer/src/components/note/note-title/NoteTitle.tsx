import { lazy, Suspense, useCallback, useState, type RefObject } from 'react'
import { cn } from '@/lib/utils'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { TitleInput } from './TitleInput'
import { ObjectAvatar } from '@/features/tag-fields/object-avatar'
import { useOptionalObjectIdentity } from '@/features/tag-fields/use-optional-object-identity'
import { useT } from '@memry/i18n/renderer'

const LazyEmojiPicker = lazy(async () => ({
  default: (await import('./EmojiPicker')).EmojiPicker
}))

export interface NoteTitleProps {
  noteId?: string
  emoji: string | null
  /** Pastel background color ID for the note's icon badge */
  iconColor?: string | null
  title: string
  placeholder?: string
  onTitleChange: (title: string) => void | Promise<void>
  autoFocus?: boolean
  disabled?: boolean
  /** Optional external ref to the title textarea (e.g. to focus from the menu) */
  inputRef?: RefObject<HTMLTextAreaElement | null>
  /**
   * Persist a new icon, or `null` to clear it. When given, the icon next to the
   * title becomes a button that opens the shared picker. Notes without an icon
   * show nothing — the note page never offers a default placeholder glyph.
   */
  onIconChange?: (icon: string | null) => void
  /** Persist a new pastel badge color ID, or `null` for no background. */
  onIconColorChange?: (color: string | null) => void
  /** See `TitleInput`'s `fresh`. */
  fresh?: boolean
  onFreshEnd?: () => void
}

export function NoteTitle({
  noteId,
  emoji,
  iconColor,
  title,
  placeholder,
  onTitleChange,
  autoFocus = false,
  disabled = false,
  inputRef,
  onIconChange,
  onIconColorChange,
  fresh,
  onFreshEnd
}: NoteTitleProps) {
  const { t } = useT('notes')
  const [pickerOpen, setPickerOpen] = useState(false)
  const identity = useOptionalObjectIdentity(noteId)
  const allowColor = Boolean(onIconColorChange)

  const handleIconSelect = useCallback(
    (value: string) => {
      onIconChange?.(value)
      if (!allowColor) {
        setPickerOpen(false)
      }
    },
    [allowColor, onIconChange]
  )

  const handleIconRemove = useCallback(() => {
    onIconChange?.(null)
    setPickerOpen(false)
  }, [onIconChange])

  const iconBoxClass =
    'flex items-center justify-center shrink-0 size-14 rounded-xl overflow-hidden'
  const icon = emoji ? (
    <NoteIconDisplay
      value={emoji}
      badge
      iconColor={iconColor}
      badgeClassName="size-14 rounded-xl text-[32px]"
      customIconClassName="size-10 object-contain"
    />
  ) : null

  return (
    <div className={cn('relative flex items-center gap-3')}>
      {!emoji && identity && <ObjectAvatar look={identity} title={title} size={48} />}
      {emoji &&
        (onIconChange && !disabled ? (
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="note-title-icon"
                aria-label={t('tree.actions.setIcon')}
                className={cn(
                  iconBoxClass,
                  'transition-[background-color,filter] hover:bg-sidebar-terracotta/8 hover:brightness-95'
                )}
              >
                {icon}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={6}
              className="w-auto border-0 bg-transparent p-0 shadow-none"
            >
              <Suspense fallback={null}>
                <LazyEmojiPicker
                  isOpen
                  embedded
                  onClose={() => setPickerOpen(false)}
                  onSelect={handleIconSelect}
                  onRemove={handleIconRemove}
                  hasEmoji
                  allowColor={allowColor}
                  currentIcon={emoji}
                  iconColor={iconColor}
                  onColorChange={onIconColorChange}
                />
              </Suspense>
            </PopoverContent>
          </Popover>
        ) : (
          <div className={iconBoxClass}>{icon}</div>
        ))}

      <div className="min-w-0 flex-1">
        <TitleInput
          value={title}
          placeholder={placeholder ?? t('editor.title.untitled')}
          onChange={onTitleChange}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- deliberate focus on open of a dialog/inline editor/search field the user just invoked
          autoFocus={autoFocus}
          disabled={disabled}
          inputRef={inputRef}
          fresh={fresh}
          onFreshEnd={onFreshEnd}
        />
      </div>
    </div>
  )
}
