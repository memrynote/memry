import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'

const LazyEmojiPicker = lazy(async () => ({
  default: (await import('@/components/note/note-title/EmojiPicker')).EmojiPicker
}))

const TRIGGER_BUTTON_CLASS =
  'flex h-5 w-5 items-center justify-center rounded text-base leading-none'

interface IconPickerButtonProps {
  /** Glyph shown inside the clickable button (default icon or custom emoji/icon). */
  children: React.ReactNode
  /** True when a custom icon is set — enables the picker's Remove action. */
  hasIcon: boolean
  /** Receives the picked icon value, or `null` when removed. */
  onIconChange: (icon: string | null) => void
  ariaLabel: string
  /** Optional element rendered before the icon button (e.g. a folder expand chevron). */
  leading?: React.ReactNode
  /** Controlled open state. Omit for self-managed open/close on click. */
  pickerOpen?: boolean
  onPickerOpenChange?: (open: boolean) => void
  /** Enable the post-pick background color step (notes, folders, canvases). */
  allowColor?: boolean
  /** Current icon/emoji value for the picker's color preview and quick-recolor button. */
  currentIcon?: string | null
  /** Current icon color id, or null/undefined for no background. */
  iconColor?: string | null
  /** Persists a chosen color id, or `null` for no background. */
  onColorChange?: (color: string | null) => void
}

/**
 * A clickable icon glyph that opens the emoji/icon picker, anchored via a portal.
 * Shared by folder, note, and canvas rows so their icons stay the same size and
 * behaviour. The button's font size is the row's icon size: emoji, library, and
 * custom image icons all render one em of it, the box of the built-in 16px
 * glyphs.
 */
export function IconPickerButton({
  children,
  hasIcon,
  onIconChange,
  ariaLabel,
  leading,
  pickerOpen,
  onPickerOpenChange,
  allowColor = false,
  currentIcon,
  iconColor,
  onColorChange
}: IconPickerButtonProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)
  const interactedOutsideRef = useRef(false)

  const isControlled = pickerOpen !== undefined
  const isPickerOpen = isControlled ? pickerOpen : uncontrolledOpen

  const setPickerOpen = useCallback(
    (open: boolean) => {
      if (isControlled) {
        onPickerOpenChange?.(open)
      } else {
        setUncontrolledOpen(open)
      }
    },
    [isControlled, onPickerOpenChange]
  )

  useLayoutEffect(() => {
    if (!wasOpenRef.current && isPickerOpen) {
      interactedOutsideRef.current = false
    } else if (wasOpenRef.current && !isPickerOpen) {
      const active = document.activeElement
      if (!interactedOutsideRef.current && (!active || active === document.body)) {
        triggerRef.current?.focus()
      }
      interactedOutsideRef.current = false
    }
    wasOpenRef.current = isPickerOpen
  }, [isPickerOpen])

  const handleSelect = useCallback(
    (value: string) => {
      onIconChange(value)
      if (!allowColor) {
        setPickerOpen(false)
      }
    },
    [allowColor, onIconChange, setPickerOpen]
  )

  const handleRemove = useCallback(() => {
    onIconChange(null)
    setPickerOpen(false)
  }, [onIconChange, setPickerOpen])

  const handleClose = useCallback(() => {
    setPickerOpen(false)
  }, [setPickerOpen])

  if (!isPickerOpen) {
    return (
      <div className="shrink-0 flex items-center gap-0.5">
        {leading}

        <button
          ref={triggerRef}
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            setPickerOpen(true)
          }}
          className={TRIGGER_BUTTON_CLASS}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={false}
        >
          {children}
        </button>
      </div>
    )
  }

  return (
    <div className="shrink-0 flex items-center gap-0.5">
      {leading}

      <Popover open={isPickerOpen} onOpenChange={setPickerOpen}>
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            onClick={(e) => e.stopPropagation()}
            className={TRIGGER_BUTTON_CLASS}
            aria-label={ariaLabel}
          >
            {children}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="right"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          // Radix's default shift limiter keeps the panel glued to its row, which
          // on a short window intermittently left the bottom of the panel below
          // the window edge instead of clamping it. 'always' drops the limiter,
          // so the panel is shifted fully back into view every time.
          sticky="always"
          className="w-auto border-0 bg-transparent p-0 shadow-none"
          onClick={(e) => e.stopPropagation()}
          onInteractOutside={(e) => {
            if (!(e.target instanceof Node && triggerRef.current?.contains(e.target))) {
              interactedOutsideRef.current = true
            }
          }}
        >
          <Suspense fallback={null}>
            <LazyEmojiPicker
              isOpen
              embedded
              onClose={handleClose}
              onSelect={handleSelect}
              onRemove={handleRemove}
              hasEmoji={hasIcon}
              allowColor={allowColor}
              currentIcon={currentIcon}
              iconColor={iconColor}
              onColorChange={onColorChange}
            />
          </Suspense>
        </PopoverContent>
      </Popover>
    </div>
  )
}
