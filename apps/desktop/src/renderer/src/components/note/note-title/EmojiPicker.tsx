import { useRef, useCallback, useState, useLayoutEffect, type RefObject } from 'react'
import Picker from '@emoji-mart/react'
import data from '@emoji-mart/data'
import { useTheme } from 'next-themes'
import {
  DEFAULT_ICON_COLOR,
  getIconSwatchCss,
  normalizeIconColor,
  type IconColorId
} from '@memry/contracts/icon-colors'
import { cn } from '@/lib/utils'
import { useClickOutside } from './use-click-outside'
import { X } from '@/lib/icons'
import { HugeIconGrid } from './HugeIconGrid'
import { CustomIconGrid } from './CustomIconGrid'
import { IconColorPicker } from './IconColorPicker'
import { toCustomIconValue, toIconValue } from './emoji-icon-utils'
import { useT } from '@memry/i18n/renderer'

type PickerTab = 'emoji' | 'icons' | 'custom'
type PickerView = 'icon' | 'color'

interface ContentSize {
  width: number
  height: number
}

const EMOJI_CATEGORIES = [
  'frequent',
  'people',
  'nature',
  'foods',
  'activity',
  'places',
  'objects',
  'symbols',
  'flags'
] as const

interface EmojiPickerProps {
  isOpen: boolean
  onClose: () => void
  onSelect: (emoji: string) => void
  onRemove: () => void
  hasEmoji: boolean
  /**
   * When hosted inside a layer that already provides anchoring + dismissal
   * (e.g. a Radix Popover in the tag icon chip), render as a static panel
   * instead of an absolutely-positioned floating one, and let the host own
   * outside-click. Needed so the picker is clickable inside a modal Dialog.
   */
  embedded?: boolean
  /**
   * Offer the uploaded-icon tab. Off where the icon is drawn outside the vault
   * that stores the image (vault icons): the image would not resolve there.
   */
  allowCustom?: boolean
  /**
   * Enable the post-pick background color step and quick-recolor button.
   * Opt-in (defaults to `false`) so tags, projects, vaults, and templates keep
   * their immediate-close picker behavior.
   */
  allowColor?: boolean
  /** Currently assigned icon/emoji on the target item, used for quick recoloring and preview. */
  currentIcon?: string | null
  /** Currently assigned icon color id, or null/undefined for default gray. */
  iconColor?: string | null
  /** Persists a chosen color id, or `null` for default gray. */
  onColorChange?: (color: string | null) => void
}

interface EmojiData {
  native: string
  id: string
  name: string
  unified: string
  keywords: string[]
  shortcodes: string
}

function useEmojiContentSize(
  contentRef: RefObject<HTMLDivElement | null>,
  isOpen: boolean,
  activeTab: PickerTab,
  view: PickerView
): ContentSize | null {
  const [contentSize, setContentSize] = useState<ContentSize | null>(null)

  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el || !isOpen || view !== 'icon') return undefined

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry || activeTab !== 'emoji') return
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) {
        setContentSize({ width, height })
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [contentRef, isOpen, activeTab, view])

  return contentSize
}

interface EmojiPickerTabBarProps {
  activeTab: PickerTab
  allowCustom: boolean
  showColorButton: boolean
  activeColorId: IconColorId
  onSelectTab: (tab: PickerTab) => void
  onOpenColor: () => void
}

function EmojiPickerTabBar({
  activeTab,
  allowCustom,
  showColorButton,
  activeColorId,
  onSelectTab,
  onOpenColor
}: EmojiPickerTabBarProps) {
  const { t } = useT('notes')
  const tabs: Array<{ id: PickerTab; label: string }> = [
    { id: 'emoji', label: t('menus.emoji.emojiTab') },
    { id: 'icons', label: t('menus.emoji.iconsTab') }
  ]
  if (allowCustom) {
    tabs.push({ id: 'custom', label: t('menus.emoji.customTab') })
  }

  return (
    <div className="flex shrink-0 items-center border-b border-border">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onSelectTab(tab.id)}
          className={cn(
            'flex-1 px-4 py-2 text-sm font-medium transition-colors',
            activeTab === tab.id
              ? 'text-foreground border-b-2 border-foreground'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {tab.label}
        </button>
      ))}
      {showColorButton && (
        <div className="flex shrink-0 items-center pe-2 ps-1">
          <button
            type="button"
            onClick={onOpenColor}
            aria-label={t('menus.emoji.colorButton')}
            title={t('menus.emoji.colorButton')}
            data-testid="emoji-picker-color-button"
            style={getIconSwatchCss(activeColorId)}
            className="size-6 shrink-0 rounded-[7px] border transition-transform duration-100 hover:scale-105 active:scale-95 motion-reduce:transition-none motion-reduce:hover:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/60 focus-visible:ring-offset-1"
          />
        </div>
      )}
    </div>
  )
}

interface EmojiPickerBodyProps {
  activeTab: PickerTab
  contentRef: RefObject<HTMLDivElement | null>
  contentSize: ContentSize | null
  theme: 'dark' | 'light'
  onEmojiSelect: (emoji: EmojiData) => void
  onIconSelect: (iconName: string) => void
  onCustomIconSelect: (iconId: string) => void
}

function EmojiPickerBody({
  activeTab,
  contentRef,
  contentSize,
  theme,
  onEmojiSelect,
  onIconSelect,
  onCustomIconSelect
}: EmojiPickerBodyProps) {
  const lockedStyle =
    activeTab !== 'emoji' && contentSize
      ? { width: contentSize.width, height: contentSize.height, overflow: 'hidden' }
      : undefined

  return (
    <div ref={contentRef} className="min-h-0 overflow-y-auto" style={lockedStyle}>
      {activeTab === 'emoji' && (
        <Picker
          data={data}
          onEmojiSelect={onEmojiSelect}
          theme={theme}
          previewPosition="none"
          skinTonePosition="none"
          maxFrequentRows={2}
          perLine={8}
          navPosition="bottom"
          searchPosition="sticky"
          emojiSize={28}
          emojiButtonSize={36}
          categories={[...EMOJI_CATEGORIES]}
        />
      )}
      {activeTab === 'icons' && <HugeIconGrid onSelect={onIconSelect} />}
      {activeTab === 'custom' && <CustomIconGrid onSelect={onCustomIconSelect} />}
    </div>
  )
}

function EmojiPickerRemoveFooter({ onRemove }: { onRemove: () => void }) {
  const { t: tCommon } = useT('common')

  return (
    <div className="shrink-0 border-t border-border p-2">
      <button
        type="button"
        onClick={onRemove}
        className={cn(
          'flex w-full items-center justify-center gap-2 rounded-md px-3 py-2',
          'text-sm text-muted-foreground',
          'transition-colors duration-150',
          'hover:bg-muted hover:text-foreground'
        )}
      >
        <X className="h-4 w-4" />
        {tCommon('button.remove')}
      </button>
    </div>
  )
}

export function EmojiPicker(props: EmojiPickerProps) {
  if (!props.isOpen) return null
  return <EmojiPickerPanel {...props} />
}

function EmojiPickerPanel({
  isOpen,
  onClose,
  onSelect,
  onRemove,
  hasEmoji,
  embedded = false,
  allowCustom = true,
  allowColor = false,
  currentIcon = null,
  iconColor = null,
  onColorChange
}: EmojiPickerProps) {
  const { t } = useT('notes')
  const pickerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [activeTab, setActiveTab] = useState<PickerTab>('emoji')
  const [view, setView] = useState<PickerView>('icon')
  const [pickedIcon, setPickedIcon] = useState<string | null>(null)
  const { resolvedTheme } = useTheme()

  const activeIcon = pickedIcon ?? currentIcon
  const effectiveHasEmoji = hasEmoji || pickedIcon !== null
  const contentSize = useEmojiContentSize(contentRef, isOpen, activeTab, view)

  // When embedded, the host (Popover) owns dismissal — avoid a double handler.
  useClickOutside(pickerRef, onClose, isOpen && !embedded)

  const handlePickedValue = useCallback(
    (value: string) => {
      onSelect(value)
      if (allowColor) {
        setPickedIcon(value)
        setView('color')
      } else {
        onClose()
      }
    },
    [allowColor, onSelect, onClose]
  )

  const handleEmojiSelect = useCallback(
    (emoji: EmojiData) => handlePickedValue(emoji.native),
    [handlePickedValue]
  )

  const handleIconSelect = useCallback(
    (iconName: string) => handlePickedValue(toIconValue(iconName)),
    [handlePickedValue]
  )

  const handleCustomIconSelect = useCallback(
    (iconId: string) => handlePickedValue(toCustomIconValue(iconId)),
    [handlePickedValue]
  )

  const handleColorSelect = useCallback(
    (color: string | null) => {
      onColorChange?.(color)
      onClose()
    },
    [onColorChange, onClose]
  )

  const handleRemove = useCallback(() => {
    onRemove()
    onClose()
  }, [onRemove, onClose])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    },
    [onClose]
  )

  const activeColorId = normalizeIconColor(iconColor) ?? DEFAULT_ICON_COLOR
  const showColorStep = allowColor && view === 'color' && Boolean(activeIcon)
  const showColorButton = allowColor && effectiveHasEmoji && Boolean(activeIcon)

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- handler only stops propagation or handles pointer for an enclosing widget; keyboard path is on the child control
    <div
      ref={pickerRef}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA widget pattern; native tag would change styling or behavior
      role="dialog"
      aria-modal="true"
      aria-label={t('menus.emoji.aria')}
      onKeyDown={handleKeyDown}
      className={cn(
        embedded
          ? // Cap the panel at the room the host Popover measured so a short window
            // shrinks the scrollable grid instead of pushing the tab bar off the top
            // edge (#1984). The var is inherited from the Popover content and resolves
            // to `none` outside one, so the free-floating panel is unaffected.
            'relative flex max-h-(--radix-popover-content-available-height) flex-col overflow-hidden'
          : 'absolute start-0 top-full z-50 mt-2',
        'rounded-xl border border-border bg-popover shadow-lg',
        'animate-in fade-in-0 zoom-in-95 duration-150'
      )}
    >
      {showColorStep && activeIcon ? (
        <IconColorPicker
          currentIcon={activeIcon}
          selectedColor={iconColor}
          onSelectColor={handleColorSelect}
          onBack={() => setView('icon')}
          onDone={onClose}
        />
      ) : (
        <>
          <EmojiPickerTabBar
            activeTab={activeTab}
            allowCustom={allowCustom}
            showColorButton={showColorButton}
            activeColorId={activeColorId}
            onSelectTab={setActiveTab}
            onOpenColor={() => setView('color')}
          />
          <EmojiPickerBody
            activeTab={activeTab}
            contentRef={contentRef}
            contentSize={contentSize}
            theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
            onEmojiSelect={handleEmojiSelect}
            onIconSelect={handleIconSelect}
            onCustomIconSelect={handleCustomIconSelect}
          />
          {effectiveHasEmoji && <EmojiPickerRemoveFooter onRemove={handleRemove} />}
        </>
      )}
    </div>
  )
}
