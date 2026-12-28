import {
  DEFAULT_ICON_COLOR,
  getIconColorCss,
  normalizeIconColor
} from '@memry/contracts/icon-colors'
import {
  isCustomIconValue,
  isIconValue,
  parseCustomIconId,
  parseIconName
} from '@/components/note/note-title/emoji-icon-utils'
import { cn } from '@/lib/utils'
import { useCustomIcon } from './custom-icons-store'
import { HugeIconByName } from './hugeicon-renderer'

/**
 * The box a folder's custom icon gets in the folder-view header: 20px, the size
 * the chip reserves. Without it a URL-backed icon renders at the chip's text
 * size and is hard to identify.
 */
export const FOLDER_CUSTOM_ICON_CLASS = 'size-5'

/**
 * Default box for every icon kind: one em of the surrounding text, the box an
 * emoji glyph already takes. Library SVGs otherwise render at their 24px
 * default and custom images at their intrinsic size, so the three kinds would
 * differ in size on the same row.
 */
const TEXT_SIZED_ICON_CLASS = 'h-[1em] w-[1em]'
const BADGE_LIBRARY_ICON_CLASS = 'h-[65%] w-[65%]'
const BADGE_CUSTOM_ICON_CLASS = 'h-[72%] w-[72%]'
// Color emoji glyphs (e.g. Apple Color Emoji) paint ~1.25em wide/tall; scaling
// to 0.85em inside a badge keeps them centered with the same inner breathing
// room as the 65% library icons across 16px, 18px, 20px, 28px, and 56px tiles.
const BADGE_EMOJI_CLASS = 'text-[0.85em]'

/**
 * A user-uploaded icon, sized to the surrounding text so one component covers
 * a sidebar row and a note title alike — or to `customIconClassName` where the
 * caller needs a different box (the folder-view header, the note title tile).
 *
 * The library is loaded asynchronously and an icon can also be missing outright
 * (deleted on another device while a folder still points at it), so an unknown
 * id renders an empty box of the same size rather than a broken-image glyph:
 * the row is laid out once, whether the icon arrives or never does.
 */
function CustomIconImage({
  id,
  className,
  customIconClassName = TEXT_SIZED_ICON_CLASS
}: {
  id: string
  className?: string
  customIconClassName?: string
}): React.JSX.Element {
  const icon = useCustomIcon(id)

  return (
    <span className={cn('inline-flex items-center justify-center leading-none', className)}>
      {icon ? (
        <img
          src={icon.url}
          alt={icon.name}
          draggable={false}
          className={cn('object-contain', customIconClassName)}
        />
      ) : (
        <span className={customIconClassName} />
      )}
    </span>
  )
}

export function NoteIconDisplay({
  value,
  className,
  customIconClassName,
  badge = false,
  iconColor,
  badgeClassName
}: {
  value: string
  className?: string
  /** Box for a `custom:` image icon only; emoji and library icons ignore it. */
  customIconClassName?: string
  /** Wrap the icon in a theme-aware tinted rounded-square badge (notes, folders, canvases). */
  badge?: boolean
  /** Named color id from `@memry/contracts/icon-colors`; null/undefined renders no background. */
  iconColor?: string | null
  /** Optional class overrides for the badge wrapper (defaults to `size-5 rounded-[6px] text-[12px]`). */
  badgeClassName?: string
}): React.JSX.Element {
  if (badge) {
    const colorId = normalizeIconColor(iconColor) ?? DEFAULT_ICON_COLOR
    const colorStyle = colorId === DEFAULT_ICON_COLOR ? undefined : getIconColorCss(colorId)

    let inner: React.JSX.Element
    if (isIconValue(value)) {
      inner = (
        <HugeIconByName
          name={parseIconName(value)}
          className={cn(colorStyle ? BADGE_LIBRARY_ICON_CLASS : 'size-full', className)}
        />
      )
    } else if (isCustomIconValue(value)) {
      inner = (
        <CustomIconImage
          id={parseCustomIconId(value)}
          className={cn('h-full w-full', className)}
          customIconClassName={
            customIconClassName ?? (colorStyle ? BADGE_CUSTOM_ICON_CLASS : 'size-full')
          }
        />
      )
    } else {
      inner = (
        <span
          className={cn(
            'inline-flex items-center justify-center font-emoji leading-none',
            colorStyle ? BADGE_EMOJI_CLASS : 'text-[1.25em]',
            className
          )}
        >
          {value}
        </span>
      )
    }

    return (
      <span
        data-icon-badge=""
        data-icon-color={colorId}
        style={colorStyle}
        className={cn(
          'inline-flex shrink-0 items-center justify-center leading-none size-5 text-[12px]',
          colorStyle && 'overflow-hidden rounded-[6px] border',
          badgeClassName
        )}
      >
        {inner}
      </span>
    )
  }

  if (isIconValue(value)) {
    return (
      <HugeIconByName
        name={parseIconName(value)}
        className={cn(TEXT_SIZED_ICON_CLASS, className)}
      />
    )
  }
  if (isCustomIconValue(value)) {
    return (
      <CustomIconImage
        id={parseCustomIconId(value)}
        className={className}
        customIconClassName={customIconClassName}
      />
    )
  }
  // `font-emoji` pins the glyph to a color emoji font (see emoji-font.css) so
  // the icon matches what the picker showed, whatever the UI font is. A color
  // emoji glyph is wider than 1em, so the box is pinned to 1em like the other
  // kinds and the glyph centres in it; otherwise the label beside an emoji
  // starts further along than beside a library icon or an image.
  return (
    <span
      className={cn(
        'inline-flex items-center justify-center font-emoji leading-none',
        TEXT_SIZED_ICON_CLASS,
        className
      )}
    >
      {value}
    </span>
  )
}
