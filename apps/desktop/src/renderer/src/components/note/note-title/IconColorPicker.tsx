import { useCallback, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_ICON_COLOR,
  ICON_COLOR_IDS,
  getIconSwatchCss,
  normalizeIconColor,
  type IconColorId
} from '@memry/contracts/icon-colors'
import { useT } from '@memry/i18n/renderer'
import { ArrowLeft, Check, Search, X } from '@/lib/icons'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { cn } from '@/lib/utils'

export function NoBackgroundMark() {
  return (
    <span
      aria-hidden="true"
      className="block h-0.5 w-full -rotate-45 rounded-full bg-destructive"
    />
  )
}

const COLOR_LABEL_KEYS = {
  default: 'menus.emoji.colors.default',
  coral: 'menus.emoji.colors.coral',
  pink: 'menus.emoji.colors.pink',
  orchid: 'menus.emoji.colors.orchid',
  purple: 'menus.emoji.colors.purple',
  indigo: 'menus.emoji.colors.indigo',
  cobalt: 'menus.emoji.colors.cobalt',
  blue: 'menus.emoji.colors.blue',
  sky: 'menus.emoji.colors.sky',
  cyan: 'menus.emoji.colors.cyan',
  teal: 'menus.emoji.colors.teal',
  emerald: 'menus.emoji.colors.emerald',
  green: 'menus.emoji.colors.green',
  lime: 'menus.emoji.colors.lime',
  yellow: 'menus.emoji.colors.yellow',
  amber: 'menus.emoji.colors.amber',
  orange: 'menus.emoji.colors.orange',
  red: 'menus.emoji.colors.red'
} as const satisfies Record<IconColorId, string>

export interface IconColorPickerProps {
  currentIcon: string
  selectedColor?: string | null
  onSelectColor: (color: string | null) => void
  onBack: () => void
  onDone: () => void
}

const FOCUS_RING_CLASS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/60 focus-visible:ring-offset-1'

export function IconColorPicker({
  currentIcon,
  selectedColor,
  onSelectColor,
  onBack,
  onDone
}: IconColorPickerProps): React.JSX.Element {
  const { t } = useT('notes')
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  const activeColorId: IconColorId = normalizeIconColor(selectedColor) ?? DEFAULT_ICON_COLOR

  const filteredColors = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    return ICON_COLOR_IDS.map((id) => ({
      id,
      label: t(COLOR_LABEL_KEYS[id])
    })).filter(
      ({ id, label }) =>
        trimmed === '' || label.toLowerCase().includes(trimmed) || id.includes(trimmed)
    )
  }, [query, t])

  const handleClearSearch = useCallback(() => {
    setQuery('')
    searchRef.current?.focus()
  }, [])

  return (
    <div className="flex w-[288px] flex-col" data-testid="icon-color-picker">
      <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={t('menus.emoji.colorBack')}
          className={cn(
            'flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
            FOCUS_RING_CLASS
          )}
        >
          <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
        </button>

        <div className="flex min-w-0 items-center gap-2">
          <NoteIconDisplay
            value={currentIcon}
            badge
            iconColor={selectedColor}
            badgeClassName="size-7 rounded-[7px] text-[15px]"
          />
          <span className="truncate text-xs font-medium text-foreground">
            {t('menus.emoji.colorTitle')}
          </span>
        </div>

        <button
          type="button"
          onClick={onDone}
          className={cn(
            'rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
            FOCUS_RING_CLASS
          )}
        >
          {t('menus.emoji.colorDone')}
        </button>
      </div>

      <div className="flex flex-col gap-3 p-3">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute start-2.5 size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('menus.emoji.colorSearchPlaceholder')}
            aria-label={t('menus.emoji.colorSearchPlaceholder')}
            autoComplete="off"
            className={cn(
              'h-8 w-full rounded-[10px] border border-border/60 bg-muted/60 ps-8 pe-7 text-xs text-foreground placeholder:text-muted-foreground transition-colors',
              'focus:border-foreground/30 focus:bg-background',
              FOCUS_RING_CLASS
            )}
          />
          {query && (
            <button
              type="button"
              onClick={handleClearSearch}
              aria-label={t('menus.emoji.clearSearch')}
              className={cn(
                'absolute end-2 flex size-4 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground',
                FOCUS_RING_CLASS
              )}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        {filteredColors.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 py-6 text-center text-muted-foreground">
            <span className="text-xs">{t('menus.emoji.colorNoMatches')}</span>
            <button
              type="button"
              onClick={handleClearSearch}
              className={cn('rounded text-xs underline hover:text-foreground', FOCUS_RING_CLASS)}
            >
              {t('menus.emoji.clearSearch')}
            </button>
          </div>
        ) : (
          <div
            role="radiogroup"
            aria-label={t('menus.emoji.colorTitle')}
            className="grid grid-cols-6 gap-2"
          >
            {filteredColors.map(({ id, label }) => {
              const isSelected = id === activeColorId
              return (
                <button
                  key={id}
                  type="button"
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom color swatch tile in a radiogroup; native radio input cannot render the swatch directly
                  role="radio"
                  aria-checked={isSelected}
                  aria-label={label}
                  title={label}
                  data-color-id={id}
                  style={id === DEFAULT_ICON_COLOR ? undefined : getIconSwatchCss(id)}
                  onClick={() => onSelectColor(id === DEFAULT_ICON_COLOR ? null : id)}
                  className={cn(
                    'flex h-9 w-9 items-center justify-center rounded-[10px] border transition-transform duration-100 hover:scale-105 active:scale-95 motion-reduce:transition-none motion-reduce:hover:scale-100',
                    id === DEFAULT_ICON_COLOR &&
                      isSelected &&
                      'ring-2 ring-foreground/60 ring-offset-1',
                    FOCUS_RING_CLASS
                  )}
                >
                  {id === DEFAULT_ICON_COLOR ? (
                    <NoBackgroundMark />
                  ) : (
                    isSelected && <Check className="size-4" strokeWidth={2.5} aria-hidden="true" />
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
