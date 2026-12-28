import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import {
  CUSTOM_ICON_INPUT_EXTENSIONS,
  CUSTOM_ICON_MAX_INPUT_BYTES,
  CUSTOM_ICON_NAME_MAX_LENGTH,
  type CustomIconInputExtension
} from '@memry/contracts/custom-icons-api'
import { useT } from '@memry/i18n/renderer'
import { cn } from '@/lib/utils'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { refreshCustomIcons, useCustomIcons } from '@/lib/custom-icons-store'
import { customIconsService } from '@/services/custom-icons-service'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  ownsArrowKeys,
  useSearchScrollReset,
  useVirtualFocusRequest
} from '@/components/tasks/virtual-picker-utils'
import { ArrowRight, Check, Link, Loader2, Pencil, Trash2, Upload, X } from '@/lib/icons'

const log = createLogger('CustomIconGrid')

export const CUSTOM_ICON_VIRTUALIZE_THRESHOLD = 40
const CUSTOM_ICON_ROW_HEIGHT_PX = 38
const CUSTOM_ICON_VIRTUAL_OVERSCAN = 5
const CUSTOM_ICON_INITIAL_RECT: Rect = { width: 300, height: 240 }

const observeCustomIconScrollRect = createObserveScrollElementRect(CUSTOM_ICON_INITIAL_RECT)

const ACCEPT = CUSTOM_ICON_INPUT_EXTENSIONS.map((ext) => `.${ext}`).join(',')

type CustomIconItem = ReturnType<typeof useCustomIcons>[number]

function extensionOf(fileName: string): CustomIconInputExtension | null {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  return CUSTOM_ICON_INPUT_EXTENSIONS.find((known) => known === ext) ?? null
}

function defaultNameFor(fileName: string): string {
  const withoutExt = fileName.replace(/\.[^.]+$/, '').trim()
  return (withoutExt || fileName).slice(0, CUSTOM_ICON_NAME_MAX_LENGTH)
}

interface CustomIconRowProps {
  icon: CustomIconItem
  isRenaming: boolean
  renameDraft: string
  onRenameDraftChange: (value: string) => void
  onStartRename: (id: string, name: string) => void
  onCommitRename: () => void
  onCancelRename: () => void
  onSelect: (iconId: string) => void
  onDelete: (id: string) => void
}

const CustomIconRowContent = memo(function CustomIconRowContent({
  icon,
  isRenaming,
  renameDraft,
  onRenameDraftChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onSelect,
  onDelete
}: CustomIconRowProps): React.JSX.Element {
  const { t } = useT('notes')

  if (isRenaming) {
    return (
      <>
        <img
          src={icon.url}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-6 w-6 shrink-0 object-contain"
          draggable={false}
        />
        <input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- deliberate focus on open of a dialog/inline editor/search field the user just invoked
          autoFocus
          value={renameDraft}
          maxLength={CUSTOM_ICON_NAME_MAX_LENGTH}
          onChange={(event) => onRenameDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onCommitRename()
            if (event.key === 'Escape') onCancelRename()
          }}
          aria-label={t('menus.emoji.custom.renameLabel')}
          className="h-7 min-w-0 flex-1 rounded border border-border bg-transparent px-2 text-sm outline-none focus:border-foreground/40"
        />
        <button
          type="button"
          onClick={onCommitRename}
          aria-label={t('menus.emoji.custom.saveName')}
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onCancelRename}
          aria-label={t('menus.emoji.custom.cancelRename')}
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </>
    )
  }

  return (
    <>
      <button
        type="button"
        data-custom-icon-id={icon.id}
        onClick={() => onSelect(icon.id)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1.5 text-start hover:bg-muted"
      >
        <img
          src={icon.url}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-6 w-6 shrink-0 object-contain"
          draggable={false}
        />
        <span className="truncate text-sm">{icon.name}</span>
      </button>
      <button
        type="button"
        onClick={() => onStartRename(icon.id, icon.name)}
        aria-label={t('menus.emoji.custom.rename', { name: icon.name })}
        className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus:opacity-100"
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onDelete(icon.id)}
        aria-label={t('menus.emoji.custom.delete', { name: icon.name })}
        className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100 focus:opacity-100"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </>
  )
})

interface VirtualizedCustomIconListProps {
  icons: readonly CustomIconItem[]
  search: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
  renamingId: string | null
  renameDraft: string
  onRenameDraftChange: (value: string) => void
  onStartRename: (id: string, name: string) => void
  onCommitRename: () => void
  onCancelRename: () => void
  onSelect: (iconId: string) => void
  onDelete: (id: string) => void
}

function VirtualizedCustomIconList({
  icons,
  search,
  scrollRef,
  resetScrollOnMount,
  renamingId,
  renameDraft,
  onRenameDraftChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onSelect,
  onDelete
}: VirtualizedCustomIconListProps): React.JSX.Element {
  const listRef = useRef<HTMLUListElement>(null)
  const lastAppliedFocusSeqRef = useRef(0)
  const [focusRequest, setFocusRequest] = useVirtualFocusRequest(search)

  const indexById = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < icons.length; i++) {
      map.set(icons[i].id, i)
    }
    return map
  }, [icons])

  const renamingIndex = renamingId !== null ? (indexById.get(renamingId) ?? -1) : -1
  const focusedIndex = focusRequest.key !== null ? (indexById.get(focusRequest.key) ?? -1) : -1

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const rowHeightPx = useMemo(() => Math.round(CUSTOM_ICON_ROW_HEIGHT_PX * getRootFontScale()), [])
  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback((index: number) => icons[index]?.id ?? index, [icons])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => rowHeightPx),
    [rowHeightPx]
  )

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extras: number[] = []
      if (renamingIndex >= 0 && renamingIndex < icons.length) {
        extras.push(renamingIndex)
      }
      if (focusedIndex >= 0 && focusedIndex < icons.length && focusedIndex !== renamingIndex) {
        extras.push(focusedIndex)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [renamingIndex, focusedIndex, icons.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: icons.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: CUSTOM_ICON_VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: CUSTOM_ICON_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeCustomIconScrollRect
  })

  const prevSearchRef = useRef(search)
  useLayoutEffect(() => {
    if (prevSearchRef.current === search) return
    prevSearchRef.current = search
    virtualizer.scrollToOffset(0)
  }, [search, virtualizer])

  useLayoutEffect(() => {
    if (focusRequest.seq === 0 || !focusRequest.key) {
      lastAppliedFocusSeqRef.current = 0
      return
    }
    if (lastAppliedFocusSeqRef.current === focusRequest.seq) return
    const listEl = listRef.current
    if (!listEl) return
    const buttons = listEl.querySelectorAll<HTMLButtonElement>('button[data-custom-icon-id]')
    for (const button of buttons) {
      if (button.getAttribute('data-custom-icon-id') === focusRequest.key) {
        lastAppliedFocusSeqRef.current = focusRequest.seq
        button.focus()
        return
      }
    }
  }, [focusRequest, icons])

  const navRef = useRef({ icons, indexById, search, virtualizer })
  useLayoutEffect(() => {
    navRef.current = { icons, indexById, search, virtualizer }
  })

  useEffect(() => {
    const listEl = listRef.current
    if (!listEl) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.key === 'Process' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return
      }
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
        icons: items,
        indexById: idMap,
        search: currentSearch,
        virtualizer: v
      } = navRef.current
      if (items.length === 0) return

      const active = document.activeElement
      const activeButton =
        active instanceof HTMLElement
          ? active.closest<HTMLElement>('button[data-custom-icon-id]')
          : null
      const activeId = activeButton?.getAttribute('data-custom-icon-id') ?? null
      const currentPos = activeId ? (idMap.get(activeId) ?? -1) : -1
      if (currentPos === -1) return

      event.preventDefault()

      let nextPos: number
      if (event.key === 'Home') {
        nextPos = 0
      } else if (event.key === 'End') {
        nextPos = items.length - 1
      } else {
        const step = event.key === 'ArrowDown' ? 1 : -1
        nextPos = (currentPos + step + items.length) % items.length
      }

      const target = items[nextPos]
      if (!target) return

      if (nextPos === 0) {
        v.scrollToOffset(0)
      } else {
        v.scrollToIndex(nextPos, { align: 'auto' })
      }
      setFocusRequest((prev) => ({ query: currentSearch, key: target.id, seq: prev.seq + 1 }))
    }

    listEl.addEventListener('keydown', handleKeyDown, true)
    return () => listEl.removeEventListener('keydown', handleKeyDown, true)
  }, [setFocusRequest])

  return (
    <ul
      ref={listRef}
      data-testid="custom-icon-list-virtual"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const icon = icons[virtualRow.index]
        if (!icon) return null
        const isLast = virtualRow.index === icons.length - 1
        return (
          <li
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            aria-setsize={icons.length}
            aria-posinset={virtualRow.index + 1}
            className={cn(
              'absolute top-0 start-0 end-0 group flex items-center gap-2 rounded-md px-1',
              !isLast && 'pb-0.5'
            )}
            style={{ transform: `translateY(${virtualRow.start}px)` }}
          >
            <CustomIconRowContent
              icon={icon}
              isRenaming={renamingId === icon.id}
              renameDraft={renamingId === icon.id ? renameDraft : ''}
              onRenameDraftChange={onRenameDraftChange}
              onStartRename={onStartRename}
              onCommitRename={onCommitRename}
              onCancelRename={onCancelRename}
              onSelect={onSelect}
              onDelete={onDelete}
            />
          </li>
        )
      })}
    </ul>
  )
}

interface CustomIconGridProps {
  onSelect: (iconId: string) => void
}

/**
 * The picker's third tab: the vault's own icon library.
 *
 * Icons arrive by drop, file picker or link, keep a user-editable name, and
 * stay listed until deleted — the library is the point, not a one-shot upload.
 *
 * A pasted link is downloaded by the Rust side and stored like any other
 * icon; nothing here ever renders from a remote address.
 */
export function CustomIconGrid({ onSelect }: CustomIconGridProps): React.JSX.Element {
  const { t } = useT('notes')
  const icons = useCustomIcons()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [search, setSearch] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [isDownloading, setIsDownloading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return icons
    return icons.filter((icon) => icon.name.toLowerCase().includes(query))
  }, [icons, search])

  const isVirtualized = filtered.length > CUSTOM_ICON_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, search, isVirtualized)

  const addFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return

      setIsAdding(true)
      setError(null)
      try {
        for (const file of files) {
          const ext = extensionOf(file.name)
          if (!ext) {
            setError(t('menus.emoji.custom.unsupportedFile', { name: file.name }))
            continue
          }
          // Refused here before the whole file is read into memory; Rust checks again.
          if (file.size === 0 || file.size > CUSTOM_ICON_MAX_INPUT_BYTES) {
            setError(t('errors:customIcon.tooLarge'))
            continue
          }
          await customIconsService.add(
            new Uint8Array(await file.arrayBuffer()),
            defaultNameFor(file.name),
            ext
          )
        }
        await refreshCustomIcons()
      } catch (err) {
        log.warn('Failed to add custom icon', err)
        setError(extractErrorMessage(err, t('menus.emoji.custom.addFailed')))
      } finally {
        setIsAdding(false)
      }
    },
    [t]
  )

  const addFromUrl = useCallback(
    async (link: string) => {
      const trimmed = link.trim()
      if (!trimmed) return

      setIsDownloading(true)
      setError(null)
      try {
        await customIconsService.addFromUrl(trimmed)
        await refreshCustomIcons()
        setUrl('')
      } catch (err) {
        log.warn('Failed to add custom icon from URL', err)
        setError(extractErrorMessage(err, t('menus.emoji.custom.addUrlFailed')))
      } finally {
        setIsDownloading(false)
      }
    },
    [t]
  )

  /**
   * An image dragged out of a browser arrives as a link, not a file, so the
   * same drop target takes both.
   */
  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      setIsDragging(false)
      const files = Array.from(event.dataTransfer.files)
      if (files.length > 0) {
        void addFiles(files)
        return
      }
      const dropped = (
        event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain')
      )
        .split('\n')
        .map((line) => line.trim())
        .find((line) => /^https?:\/\//i.test(line))
      if (dropped) void addFromUrl(dropped)
    },
    [addFiles, addFromUrl]
  )

  const handleDelete = useCallback(
    (id: string) => {
      void (async () => {
        try {
          await customIconsService.delete(id)
          await refreshCustomIcons()
        } catch (err) {
          log.warn('Failed to delete custom icon', err)
          setError(extractErrorMessage(err, t('menus.emoji.custom.deleteFailed')))
        }
      })()
    },
    [t]
  )

  const handleStartRename = useCallback((id: string, name: string) => {
    setRenamingId(id)
    setRenameDraft(name)
  }, [])

  const handleCancelRename = useCallback(() => {
    setRenamingId(null)
  }, [])

  const commitRename = useCallback(() => {
    const id = renamingId
    const name = renameDraft.trim()
    setRenamingId(null)
    if (!id || !name) return
    void (async () => {
      try {
        await customIconsService.rename(id, name)
        await refreshCustomIcons()
      } catch (err) {
        log.warn('Failed to rename custom icon', err)
        setError(extractErrorMessage(err, t('menus.emoji.custom.renameFailed')))
      }
    })()
  }, [renamingId, renameDraft, t])

  return (
    <div
      className="flex h-full w-full flex-col"
      onDragOver={(event) => {
        event.preventDefault()
        setIsDragging(true)
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      <div className="shrink-0 space-y-2 p-3">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('menus.emoji.custom.searchPlaceholder')}
          aria-label={t('menus.emoji.custom.searchPlaceholder')}
          className="h-8 w-full rounded-md border border-border bg-transparent px-2 text-sm outline-none focus:border-foreground/40"
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isAdding}
          className={cn(
            'flex w-full items-center justify-center gap-2 rounded-md border border-dashed px-3 py-3',
            'text-sm text-muted-foreground transition-colors',
            'hover:border-foreground/40 hover:text-foreground disabled:opacity-60',
            isDragging ? 'border-foreground/60 bg-muted/60 text-foreground' : 'border-border'
          )}
        >
          <Upload className="h-4 w-4" />
          {isAdding ? t('menus.emoji.custom.adding') : t('menus.emoji.custom.dropHint')}
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPT}
          multiple
          className="hidden"
          onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />

        <div
          className={cn(
            'flex items-center gap-2 rounded-md border border-border px-2',
            'transition-colors focus-within:border-foreground/40'
          )}
        >
          {isDownloading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
          ) : (
            <Link className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <input
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void addFromUrl(url)
              }
            }}
            disabled={isDownloading}
            placeholder={
              isDownloading
                ? t('menus.emoji.custom.downloading')
                : t('menus.emoji.custom.urlPlaceholder')
            }
            aria-label={t('menus.emoji.custom.urlLabel')}
            className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none disabled:opacity-60"
          />
          {url.trim() && !isDownloading && (
            <button
              type="button"
              onClick={() => void addFromUrl(url)}
              aria-label={t('menus.emoji.custom.urlSubmit')}
              className="rounded p-1 text-muted-foreground hover:text-foreground"
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {filtered.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-muted-foreground">
            {icons.length === 0 ? t('menus.emoji.custom.empty') : t('menus.emoji.custom.noMatches')}
          </p>
        ) : isVirtualized ? (
          <VirtualizedCustomIconList
            icons={filtered}
            search={search}
            scrollRef={scrollRef}
            resetScrollOnMount={resetScrollOnMount}
            renamingId={renamingId}
            renameDraft={renameDraft}
            onRenameDraftChange={setRenameDraft}
            onStartRename={handleStartRename}
            onCommitRename={commitRename}
            onCancelRename={handleCancelRename}
            onSelect={onSelect}
            onDelete={handleDelete}
          />
        ) : (
          <ul className="space-y-0.5">
            {filtered.map((icon) => (
              <li key={icon.id} className="group flex items-center gap-2 rounded-md px-1">
                <CustomIconRowContent
                  icon={icon}
                  isRenaming={renamingId === icon.id}
                  renameDraft={renamingId === icon.id ? renameDraft : ''}
                  onRenameDraftChange={setRenameDraft}
                  onStartRename={handleStartRename}
                  onCommitRename={commitRename}
                  onCancelRename={handleCancelRename}
                  onSelect={onSelect}
                  onDelete={handleDelete}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
