import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Picker, usePickerContext, usePickerSearch } from '@/components/ui/picker'
import type { SystemFontsState } from '@/hooks/use-system-fonts'
import {
  BUILT_IN_FONT_FAMILIES,
  FONT_FAMILY_MAP,
  fontChoiceKey,
  isFontInstalled,
  type BuiltInFontFamily,
  type FontChoice
} from '@/lib/interface-font'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { COMPACT_SELECT } from '@/components/settings/settings-primitives'

export const FONT_FAMILY_VIRTUALIZE_THRESHOLD = 40
const FONT_VIRTUAL_OVERSCAN = 4
const FONT_VIRTUAL_INITIAL_RECT: Rect = { width: 256, height: 288 }
const FONT_LIST_PADDING_PX = 4

const ROW_HEIGHT_ITEM_PX = 28
const ROW_HEIGHT_ITEM_DESC_PX = 44
const ROW_HEIGHT_HEADER_PX = 32
const ROW_HEIGHT_SEPARATOR_PX = 9
const ROW_HEIGHT_STATUS_PX = 28

const BUILT_IN_FONT_LABEL_KEYS: Record<BuiltInFontFamily, string> = {
  system: 'system',
  'sans-serif': 'sansSerif',
  serif: 'serif',
  gelasio: 'gelasio',
  geist: 'geist',
  inter: 'inter',
  monospace: 'monospace'
}

const systemFontStack = (family: string): string => `"${family}"`

interface FontPickerItem {
  key: string
  label: string
  stack: string
  notInstalled?: boolean
}

const FONT_SEARCH_FIELDS: (keyof FontPickerItem)[] = ['label']

type FontPickerRow =
  | { kind: 'section-header'; key: string; label: string }
  | { kind: 'separator'; key: string }
  | { kind: 'status'; key: string; message: string }
  | { kind: 'item'; key: string; item: FontPickerItem; optionIndex: number }

function getRootFontScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1
  const px = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(FONT_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

function ownsArrowKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

interface ScaledRowHeights {
  item: number
  itemDesc: number
  header: number
  status: number
  separator: number
  listPadding: number
}

function estimateFontRowHeight(row: FontPickerRow | undefined, heights: ScaledRowHeights): number {
  if (!row) return heights.item
  switch (row.kind) {
    case 'separator':
      return heights.separator
    case 'section-header':
      return heights.header
    case 'status':
      return heights.status
    case 'item':
      return row.item.notInstalled ? heights.itemDesc : heights.item
    default: {
      const _exhaustive: never = row
      return _exhaustive
    }
  }
}

interface VirtualizedFontFamilyRowsProps {
  rows: readonly FontPickerRow[]
  totalOptions: number
  selectedKey: string
  searchQuery: string
  notInstalledLabel: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
}

function VirtualizedFontFamilyRows({
  rows,
  totalOptions,
  selectedKey,
  searchQuery,
  notInstalledLabel,
  scrollRef,
  resetScrollOnMount
}: VirtualizedFontFamilyRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [focusRequest, setFocusRequest] = useState<{ key: string | null; seq: number }>({
    key: null,
    seq: 0
  })
  const didInitialScrollRef = useRef(false)

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const { rowIndexByKey, optionPosByKey, selectableRowIndices } = useMemo(() => {
    const byKey = new Map<string, number>()
    const posByKey = new Map<string, number>()
    const selectable: number[] = []
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (row.kind === 'item') {
        byKey.set(row.item.key, i)
        posByKey.set(row.item.key, selectable.length)
        selectable.push(i)
      }
    }
    return { rowIndexByKey: byKey, optionPosByKey: posByKey, selectableRowIndices: selectable }
  }, [rows])

  const selectedRowIndex = rowIndexByKey.get(selectedKey) ?? -1
  const focusedRowIndex = focusRequest.key ? (rowIndexByKey.get(focusRequest.key) ?? -1) : -1

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extras: number[] = []
      if (selectedRowIndex >= 0) extras.push(selectedRowIndex)
      if (focusedRowIndex >= 0 && focusedRowIndex !== selectedRowIndex) {
        extras.push(focusedRowIndex)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [selectedRowIndex, focusedRowIndex]
  )

  const scaledHeights = useMemo<ScaledRowHeights>(() => {
    const scale = getRootFontScale()
    return {
      item: Math.round(ROW_HEIGHT_ITEM_PX * scale),
      itemDesc: Math.round(ROW_HEIGHT_ITEM_DESC_PX * scale),
      header: Math.round(ROW_HEIGHT_HEADER_PX * scale),
      status: Math.round(ROW_HEIGHT_STATUS_PX * scale),
      separator: ROW_HEIGHT_SEPARATOR_PX,
      listPadding: Math.round(FONT_LIST_PADDING_PX * scale)
    }
  }, [])

  const estimateSize = useCallback(
    (index: number) => estimateFontRowHeight(rows[index], scaledHeights),
    [rows, scaledHeights]
  )
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows])

  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ): number => {
      const measured = defaultMeasureElement(element, entry, instance)
      if (measured > 0) return measured
      const rectHeight = Math.ceil(element.getBoundingClientRect().height)
      if (rectHeight > 0) return rectHeight
      const idxAttr = element.getAttribute('data-index')
      const idx = idxAttr !== null ? Number(idxAttr) : -1
      return estimateFontRowHeight(rows[idx], scaledHeights)
    },
    [rows, scaledHeights]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: FONT_VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin: scaledHeights.listPadding,
    scrollPaddingEnd: scaledHeights.listPadding,
    initialRect: FONT_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeScrollElementRect
  })

  // Scroll the selected font into view when the picker opens on a system font
  // below the initial fold (skip if the list already has a non-zero scroll offset).
  useLayoutEffect(() => {
    if (didInitialScrollRef.current) return
    didInitialScrollRef.current = true
    if (searchQuery !== '' || selectedRowIndex <= 6) return
    if ((scrollRef.current?.scrollTop ?? 0) > 0) return
    virtualizer.scrollToIndex(selectedRowIndex, { align: 'center' })
  }, [searchQuery, selectedRowIndex, scrollRef, virtualizer])

  // Reset virtualizer scroll offset synchronously when the search query changes
  // while remaining virtualized (e.g. 450 -> 80 fonts).
  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  // Move DOM focus to the target font option once pinning has mounted it.
  useLayoutEffect(() => {
    if (focusRequest.seq === 0 || !focusRequest.key) return
    const listEl = containerRef.current
    if (!listEl) return
    for (const button of listEl.querySelectorAll<HTMLButtonElement>('button[data-font-key]')) {
      if (button.dataset.fontKey === focusRequest.key) {
        button.focus()
        return
      }
    }
  }, [focusRequest, rows])

  // Keep latest navigation state in a ref so the [data-slot="picker-content"]
  // capture listener stays attached once while reading fresh rows and indices.
  const navRef = useRef({
    rows,
    selectableRowIndices,
    optionPosByKey,
    virtualizer
  })
  useEffect(() => {
    navRef.current = { rows, selectableRowIndices, optionPosByKey, virtualizer }
  })

  useEffect(() => {
    const contentEl = containerRef.current?.closest<HTMLElement>('[data-slot="picker-content"]')
    if (!contentEl) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return
      }
      if (ownsArrowKeys(event.target)) return

      const {
        rows: currentRows,
        selectableRowIndices: selectable,
        optionPosByKey: posByKey,
        virtualizer: v
      } = navRef.current
      if (selectable.length === 0) return

      event.preventDefault()

      const active = document.activeElement
      const activeKey = active instanceof HTMLElement ? active.getAttribute('data-font-key') : null
      const currentPos = activeKey ? (posByKey.get(activeKey) ?? -1) : -1

      let nextPos: number
      if (event.key === 'Home') {
        nextPos = 0
      } else if (event.key === 'End') {
        nextPos = selectable.length - 1
      } else {
        const step = event.key === 'ArrowDown' ? 1 : -1
        nextPos =
          currentPos === -1
            ? step === 1
              ? 0
              : selectable.length - 1
            : (currentPos + step + selectable.length) % selectable.length
      }

      const targetRowIndex = selectable[nextPos]
      const targetRow = currentRows[targetRowIndex]
      if (targetRow?.kind !== 'item') return

      const targetKey = targetRow.item.key
      v.scrollToIndex(targetRowIndex, { align: 'auto' })
      setFocusRequest((prev) => ({ key: targetKey, seq: prev.seq + 1 }))
    }

    contentEl.addEventListener('keydown', handleKeyDown, true)
    return () => contentEl.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  return (
    <div
      ref={containerRef}
      data-testid="font-family-picker-virtual"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index]
        if (!row) return null

        return (
          <div
            key={row.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            {row.kind === 'section-header' ? (
              <div
                role="presentation"
                className="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70"
              >
                {row.label}
              </div>
            ) : row.kind === 'separator' ? (
              <Picker.Separator />
            ) : row.kind === 'status' ? (
              <p className="py-1.5 px-2 text-muted-foreground">{row.message}</p>
            ) : (
              <Picker.Item
                value={row.item.key}
                label={row.item.label}
                description={row.item.notInstalled ? notInstalledLabel : undefined}
                indicator="check"
                className="w-full"
                aria-setsize={totalOptions}
                aria-posinset={row.optionIndex + 1}
                data-font-key={row.item.key}
                style={row.item.stack ? { fontFamily: row.item.stack } : undefined}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

// Rendered inside <Picker> so it can read the search query from context.
export function FontFamilyPickerList({
  choice,
  systemFonts
}: {
  choice: FontChoice
  systemFonts: SystemFontsState
}): React.JSX.Element {
  const { t } = useT('settings')
  const { searchQuery } = usePickerContext()
  const scrollRef = useRef<HTMLDivElement>(null)
  const prevQueryRef = useRef(searchQuery)

  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [searchQuery])

  const builtInItems = useMemo<FontPickerItem[]>(
    () =>
      BUILT_IN_FONT_FAMILIES.map((family) => ({
        key: fontChoiceKey({ kind: 'builtin', family }),
        label: t(`appearance.typography.fontFamily.options.${BUILT_IN_FONT_LABEL_KEYS[family]}`),
        stack: FONT_FAMILY_MAP[family]
      })),
    [t]
  )

  const systemItems = useMemo<FontPickerItem[]>(() => {
    const families = systemFonts.status === 'ready' ? systemFonts.families : []
    const items: FontPickerItem[] = families.map((family) => ({
      key: fontChoiceKey({ kind: 'system', family }),
      label: family,
      stack: systemFontStack(family)
    }))

    // A family saved before this picker shipped, or uninstalled since, is in no
    // enumeration. List it anyway so the saved selection stays visible, and only
    // this row needs the installed check — everything else was just enumerated.
    const selected = choice.kind === 'system' ? choice.family : null
    if (selected && !families.includes(selected)) {
      items.unshift({
        key: fontChoiceKey({ kind: 'system', family: selected }),
        label: selected,
        stack: systemFontStack(selected),
        notInstalled: !isFontInstalled(selected)
      })
    }

    return items
  }, [choice, systemFonts])

  const filteredBuiltIn = usePickerSearch(builtInItems, FONT_SEARCH_FIELDS, searchQuery)
  const filteredSystem = usePickerSearch(systemItems, FONT_SEARCH_FIELDS, searchQuery)

  const systemStatus =
    systemFonts.status === 'loading'
      ? t('appearance.typography.fontFamily.loading')
      : systemFonts.status === 'unavailable'
        ? t('appearance.typography.fontFamily.unavailable')
        : null

  const totalOptions = filteredBuiltIn.length + filteredSystem.length
  const isVirtualized = totalOptions > FONT_FAMILY_VIRTUALIZE_THRESHOLD

  const [mountMeta, setMountMeta] = useState({
    query: searchQuery,
    wasVirtualized: isVirtualized,
    resetOnVirtualMount: false
  })
  if (mountMeta.query !== searchQuery || mountMeta.wasVirtualized !== isVirtualized) {
    setMountMeta({
      query: searchQuery,
      wasVirtualized: isVirtualized,
      resetOnVirtualMount:
        mountMeta.query !== searchQuery && !mountMeta.wasVirtualized && isVirtualized
    })
  }

  const builtinSectionLabel = t('appearance.typography.fontFamily.sections.builtin')
  const systemSectionLabel = t('appearance.typography.fontFamily.sections.system')
  const notInstalledLabel = t('appearance.typography.fontFamily.notInstalled')

  const flatRows = useMemo<FontPickerRow[]>(() => {
    if (!isVirtualized) return []
    const rows: FontPickerRow[] = []
    let optionIndex = 0

    if (filteredBuiltIn.length > 0) {
      rows.push({ kind: 'section-header', key: 'section:builtin', label: builtinSectionLabel })
      for (const item of filteredBuiltIn) {
        rows.push({ kind: 'item', key: item.key, item, optionIndex })
        optionIndex++
      }
    }

    if (filteredSystem.length > 0 || systemStatus) {
      if (filteredBuiltIn.length > 0) {
        rows.push({ kind: 'separator', key: 'separator:system' })
      }
      rows.push({ kind: 'section-header', key: 'section:system', label: systemSectionLabel })
      if (systemStatus) {
        rows.push({ kind: 'status', key: 'status:system', message: systemStatus })
      }
      for (const item of filteredSystem) {
        rows.push({ kind: 'item', key: item.key, item, optionIndex })
        optionIndex++
      }
    }

    return rows
  }, [
    isVirtualized,
    filteredBuiltIn,
    filteredSystem,
    systemStatus,
    builtinSectionLabel,
    systemSectionLabel
  ])

  if (totalOptions === 0 && !systemStatus) {
    return <Picker.Empty message={t('appearance.typography.fontFamily.empty')} />
  }

  return (
    // Radix bounds the popover to the room it measured, which is several
    // hundred pixels and grows with the window. Cap the list instead so the
    // picker is the same readable height everywhere.
    <Picker.List ref={scrollRef} className="max-h-72 overflow-y-auto">
      {isVirtualized ? (
        <VirtualizedFontFamilyRows
          rows={flatRows}
          totalOptions={totalOptions}
          selectedKey={fontChoiceKey(choice)}
          searchQuery={searchQuery}
          notInstalledLabel={notInstalledLabel}
          scrollRef={scrollRef}
          resetScrollOnMount={mountMeta.resetOnVirtualMount}
        />
      ) : (
        <>
          {filteredBuiltIn.length > 0 && (
            <Picker.Section label={builtinSectionLabel}>
              {filteredBuiltIn.map((item) => (
                <Picker.Item
                  key={item.key}
                  value={item.key}
                  label={item.label}
                  indicator="check"
                  className="w-full"
                  style={item.stack ? { fontFamily: item.stack } : undefined}
                />
              ))}
            </Picker.Section>
          )}

          {(filteredSystem.length > 0 || systemStatus) && (
            <>
              {filteredBuiltIn.length > 0 && <Picker.Separator />}
              <Picker.Section label={systemSectionLabel}>
                {systemStatus && (
                  <p className="py-1.5 px-2 text-muted-foreground">{systemStatus}</p>
                )}
                {filteredSystem.map((item) => (
                  <Picker.Item
                    key={item.key}
                    value={item.key}
                    label={item.label}
                    description={item.notInstalled ? notInstalledLabel : undefined}
                    indicator="check"
                    className="w-full"
                    style={{ fontFamily: item.stack }}
                  />
                ))}
              </Picker.Section>
            </>
          )}
        </>
      )}
    </Picker.List>
  )
}

export function FontFamilyPicker({
  choice,
  systemFonts,
  onSelect
}: {
  choice: FontChoice
  systemFonts: SystemFontsState
  onSelect: (key: string) => void
}): React.JSX.Element {
  const { t } = useT('settings')

  const label =
    choice.kind === 'builtin'
      ? t(`appearance.typography.fontFamily.options.${BUILT_IN_FONT_LABEL_KEYS[choice.family]}`)
      : choice.family
  const stack =
    choice.kind === 'builtin' ? FONT_FAMILY_MAP[choice.family] : systemFontStack(choice.family)

  return (
    <Picker modal value={fontChoiceKey(choice)} onValueChange={onSelect}>
      <Picker.Trigger
        variant="button"
        chevron
        className={cn(COMPACT_SELECT, 'max-w-56')}
        aria-label={t('appearance.typography.fontFamily.label')}
      >
        <span className="truncate" style={stack ? { fontFamily: stack } : undefined}>
          {label}
        </span>
      </Picker.Trigger>
      <Picker.Content width={264} align="end">
        <Picker.Search placeholder={t('appearance.typography.fontFamily.searchPlaceholder')} />
        <FontFamilyPickerList choice={choice} systemFonts={systemFonts} />
      </Picker.Content>
    </Picker>
  )
}
