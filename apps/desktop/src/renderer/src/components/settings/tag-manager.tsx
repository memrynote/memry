import { memo, useState, useCallback, useMemo, useRef } from 'react'
import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Search, MoreHorizontal, Pencil, Merge, Trash2, Palette, Tag as TagIcon } from '@/lib/icons'
import { toast } from 'sonner'
import {
  RENAME_UNFINISHED,
  renameTagWithProgress,
  toastTagChangeFailed,
  toastTagRenamed,
  toastTagsKept,
  toastUnfinishedRename
} from '@/features/tag-fields/rename-toasts'
import { useTags, type Tag } from '@/hooks/use-tags'
import { tagsService } from '@/services/tags-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { getTagColors, COLOR_ROWS, TAG_COLORS } from '@/components/note/tags-row/tag-colors'
import { CustomColorSwatch } from '@/components/note/tags-row/CustomColorSwatch'
import { TagIconChip } from './tag-icon-chip'
import { cn } from '@/lib/utils'
import { SETTINGS_CARD } from './settings-primitives'
import { useT } from '@memry/i18n/renderer'

const VIRTUALIZE_THRESHOLD = 30
const TAG_ROW_HEIGHT_PX = 44
const VIRTUAL_OVERSCAN = 6
const VIRTUAL_INITIAL_RECT: Rect = { width: 560, height: 480 }

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

interface TagRowLabels {
  renameAria: string
  rename: string
  changeColor: string
  mergeInto: string
  delete: string
  actionsAria: (name: string) => string
}

interface TagRowProps {
  tag: Tag
  isEditing: boolean
  editValue: string
  editInputRef: React.RefObject<HTMLInputElement | null>
  labels: TagRowLabels
  onMenuOpenChange?: (tagName: string, open: boolean) => void
  onIconChange: (tagName: string, icon: string | null) => void
  onStartRename: (tagName: string) => void
  onEditChange: (value: string) => void
  onConfirmRename: () => void
  onCancelRename: () => void
  onColorTarget: (tagName: string) => void
  onMergeSource: (tagName: string) => void
  onDeleteTarget: (target: { name: string; count: number }) => void
  className?: string
  style?: React.CSSProperties
}

const TagRow = memo(function TagRow({
  tag,
  isEditing,
  editValue,
  editInputRef,
  labels,
  onMenuOpenChange,
  onIconChange,
  onStartRename,
  onEditChange,
  onConfirmRename,
  onCancelRename,
  onColorTarget,
  onMergeSource,
  onDeleteTarget,
  className,
  style
}: TagRowProps): React.JSX.Element {
  const colors = getTagColors(tag.color ?? '', tag.name)

  return (
    <div className={className} style={style}>
      <div className="flex items-center justify-between min-h-11 py-2 shrink-0 group">
        <div className="flex items-center gap-2.5 min-w-0">
          <TagIconChip
            icon={tag.icon ?? null}
            color={colors?.background ?? '#6366f1'}
            onIconChange={(icon) => onIconChange(tag.name, icon)}
          />
          {isEditing ? (
            <Input
              ref={editInputRef}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- deliberate: focus moves here when this field/dialog appears (keyboard users land on the primary input)
              autoFocus
              aria-label={labels.renameAria}
              value={editValue}
              onChange={(e) => onEditChange(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onConfirmRename()
                if (e.key === 'Escape') onCancelRename()
              }}
              onBlur={onConfirmRename}
              className="h-6 text-[13px]/4 px-1.5 w-40"
            />
          ) : (
            <span className="text-[13px]/4 text-foreground truncate">{tag.name}</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 ms-4">
          <span className="text-xs/4 text-muted-foreground tabular-nums">{tag.count}</span>
          <DropdownMenu
            onOpenChange={onMenuOpenChange ? (open) => onMenuOpenChange(tag.name, open) : undefined}
          >
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={labels.actionsAria(tag.name)}
                className="p-1 rounded text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:text-foreground transition-all"
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onStartRename(tag.name)}>
                <Pencil className="w-4 h-4 me-2" />
                {labels.rename}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onColorTarget(tag.name)}>
                <Palette className="w-4 h-4 me-2" />
                {labels.changeColor}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onMergeSource(tag.name)}>
                <Merge className="w-4 h-4 me-2" />
                {labels.mergeInto}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => onDeleteTarget({ name: tag.name, count: tag.count })}
                className="text-destructive focus:text-destructive"
              >
                <Trash2 className="w-4 h-4 me-2" />
                {labels.delete}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  )
})

function VirtualizedTagList({
  tags,
  scrollRef,
  editingTag,
  editValue,
  editInputRef,
  labels,
  onIconChange,
  onStartRename,
  onEditChange,
  onConfirmRename,
  onCancelRename,
  onColorTarget,
  onMergeSource,
  onDeleteTarget
}: {
  tags: readonly Tag[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  editingTag: string | null
  editValue: string
  editInputRef: React.RefObject<HTMLInputElement | null>
  labels: TagRowLabels
  onIconChange: (tagName: string, icon: string | null) => void
  onStartRename: (tagName: string) => void
  onEditChange: (value: string) => void
  onConfirmRename: () => void
  onCancelRename: () => void
  onColorTarget: (tagName: string) => void
  onMergeSource: (tagName: string) => void
  onDeleteTarget: (target: { name: string; count: number }) => void
}): React.JSX.Element {
  const [openMenuTag, setOpenMenuTag] = useState<string | null>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])

  const handleMenuOpenChange = useCallback((tagName: string, open: boolean) => {
    setOpenMenuTag((current) => {
      if (open) return tagName
      return current === tagName ? null : current
    })
  }, [])

  const pinnedIndices = useMemo(() => {
    const pinned: number[] = []
    if (editingTag !== null) {
      const idx = tags.findIndex((tag) => tag.name === editingTag)
      if (idx !== -1) pinned.push(idx)
    }
    if (openMenuTag !== null && openMenuTag !== editingTag) {
      const idx = tags.findIndex((tag) => tag.name === openMenuTag)
      if (idx !== -1) pinned.push(idx)
    }
    return pinned
  }, [tags, editingTag, openMenuTag])

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndices.length === 0) return base
      const merged = new Set(base)
      for (const idx of pinnedIndices) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [pinnedIndices]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: tags.length,
    getScrollElement,
    estimateSize: () => TAG_ROW_HEIGHT_PX,
    getItemKey: (index) => tags[index]?.name ?? index,
    overscan: VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect
  })

  return (
    <div className="relative w-full shrink-0" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const tag = tags[virtualRow.index]
        if (!tag) return null
        const isEditing = editingTag === tag.name
        return (
          <TagRow
            key={tag.name}
            tag={tag}
            isEditing={isEditing}
            editValue={isEditing ? editValue : ''}
            editInputRef={editInputRef}
            labels={labels}
            onMenuOpenChange={handleMenuOpenChange}
            onIconChange={onIconChange}
            onStartRename={onStartRename}
            onEditChange={onEditChange}
            onConfirmRename={onConfirmRename}
            onCancelRename={onCancelRename}
            onColorTarget={onColorTarget}
            onMergeSource={onMergeSource}
            onDeleteTarget={onDeleteTarget}
            className={cn(
              'absolute top-0 start-0 end-0',
              virtualRow.index > 0 && 'border-t border-border'
            )}
            style={{ transform: `translateY(${virtualRow.start}px)` }}
          />
        )
      })}
    </div>
  )
}

export function TagManager() {
  const { t } = useT('settings')
  const { t: tCommon } = useT('common')
  const { t: tNotes } = useT('notes')
  const { tags, isLoading, error, mergeTag, deleteTag } = useTags()
  const [search, setSearch] = useState('')
  const [editingTag, setEditingTag] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<{ name: string; count: number } | null>(null)
  const [mergeSource, setMergeSource] = useState<string | null>(null)
  const [mergeTarget, setMergeTarget] = useState('')
  const [colorTarget, setColorTarget] = useState<string | null>(null)
  const editInputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const filteredTags = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return tags
    return tags.filter((tag) => tag.name.toLowerCase().includes(needle))
  }, [tags, search])

  const rowLabels = useMemo<TagRowLabels>(
    () => ({
      renameAria: tNotes('phaseF.componentsSidebarTagRenameDialog.renameTag'),
      rename: t('tags.actions.rename'),
      changeColor: t('tags.actions.changeColor'),
      mergeInto: t('tags.actions.mergeInto'),
      delete: t('tags.actions.delete'),
      actionsAria: (name: string) => t('tags.v2.actionsAria', { name })
    }),
    [t, tNotes]
  )

  const handleStartRename = useCallback((tagName: string) => {
    setEditingTag(tagName)
    setEditValue(tagName)
  }, [])

  const handleConfirmRename = useCallback(async () => {
    if (!editingTag || !editValue.trim()) return
    const newName = editValue.trim()
    if (newName === editingTag) {
      setEditingTag(null)
      return
    }
    try {
      const result = await renameTagWithProgress(editingTag, newName)
      if (result.success) {
        toastTagRenamed(result, editingTag, newName)
      } else {
        trackRendererError('tag_rename', result.error ?? 'rename failed')
        if (result.code !== RENAME_UNFINISHED || !(await toastUnfinishedRename())) {
          toast.error(result.error ?? t('tags.toasts.renameFailed'))
        }
      }
    } catch (err) {
      trackRendererError('tag_rename', err)
      toast.error(extractErrorMessage(err, t('tags.toasts.renameFailed')))
    }
    setEditingTag(null)
  }, [editingTag, editValue, t])

  const handleConfirmRenameSync = useCallback(() => {
    void handleConfirmRename()
  }, [handleConfirmRename])

  const handleCancelRename = useCallback(() => {
    setEditingTag(null)
  }, [])

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return
    try {
      const result = await deleteTag(deleteTarget.name)
      if (result.success) {
        if (!toastTagsKept(result, deleteTarget.name, 'delete')) {
          toast.success(
            t('tags.toasts.deleted', {
              name: deleteTarget.name,
              count: result.affectedNotes ?? 0
            })
          )
        }
      } else {
        trackRendererError('tag_delete', result.error ?? 'delete failed')
        await toastTagChangeFailed(result.error ?? t('tags.toasts.deleteFailed'), result.code)
      }
    } catch (err) {
      trackRendererError('tag_delete', err)
      toast.error(extractErrorMessage(err, t('tags.toasts.deleteFailed')))
    }
    setDeleteTarget(null)
  }, [deleteTarget, deleteTag, t])

  const handleConfirmMerge = useCallback(async () => {
    if (!mergeSource || !mergeTarget) return
    try {
      const result = await mergeTag(mergeSource, mergeTarget)
      if (result.success) {
        if (!toastTagsKept(result, mergeSource, 'merge')) {
          toast.success(
            t('tags.toasts.merged', {
              source: mergeSource,
              target: mergeTarget,
              count: result.affectedItems ?? 0
            })
          )
        }
      } else {
        trackRendererError('tag_merge', result.error ?? 'merge failed')
        await toastTagChangeFailed(result.error ?? t('tags.toasts.mergeFailed'), result.code)
      }
    } catch (err) {
      trackRendererError('tag_merge', err)
      toast.error(extractErrorMessage(err, t('tags.toasts.mergeFailed')))
    }
    setMergeSource(null)
    setMergeTarget('')
  }, [mergeSource, mergeTarget, mergeTag, t])

  const handleColorChange = useCallback(
    async (colorName: string) => {
      if (!colorTarget) return
      try {
        const result = await tagsService.updateTagColor({ tag: colorTarget, color: colorName })
        if (result.success) toast.success(t('tags.toasts.colorUpdated', { name: colorTarget }))
        else toast.error(result.error ?? t('tags.toasts.colorFailed'))
      } catch (err) {
        toast.error(extractErrorMessage(err, t('tags.toasts.colorFailed')))
      }
      setColorTarget(null)
    },
    [colorTarget, t]
  )

  const handleIconChange = useCallback(
    (tagName: string, icon: string | null) => {
      void (async () => {
        try {
          const result = await tagsService.updateTagIcon({ tag: tagName, icon })
          if (!result.success) toast.error(result.error ?? t('tags.toasts.iconFailed'))
        } catch (err) {
          toast.error(extractErrorMessage(err, t('tags.toasts.iconFailed')))
        }
      })()
    },
    [t]
  )

  const colorTargetTag = useMemo(
    () => (colorTarget ? tags.find((tag) => tag.name === colorTarget) : undefined),
    [tags, colorTarget]
  )

  const mergeTargetOptions = useMemo(
    () => (mergeSource ? tags.filter((tag) => tag.name !== mergeSource) : []),
    [tags, mergeSource]
  )

  if (isLoading) {
    return <p className="text-xs/4 text-muted-foreground">{t('tags.loading')}</p>
  }

  if (error) {
    return <p className="text-xs/4 text-destructive">{error}</p>
  }

  if (tags.length === 0) {
    return <p className="text-xs/4 text-muted-foreground">{t('tags.empty')}</p>
  }

  // Key virtualization off total tag count so filtering a large list keeps the
  // virtualizer mounted instead of tearing down and remounting all rows.
  const shouldVirtualize = tags.length > VIRTUALIZE_THRESHOLD

  return (
    <div className="flex flex-col">
      <div className="relative pb-6">
        <Search className="absolute start-3 top-2 w-3.5 h-3.5 text-muted-foreground" />
        <Input
          placeholder={t('tags.filterPlaceholder')}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            if (scrollRef.current) scrollRef.current.scrollTop = 0
          }}
          className="ps-8 h-8 text-xs/4 rounded-lg border-border bg-transparent"
        />
      </div>

      <div ref={scrollRef} className={cn(SETTINGS_CARD, 'max-h-[60vh] overflow-y-auto')}>
        {filteredTags.length === 0 ? (
          <p className="text-xs/4 text-muted-foreground py-4 text-center">
            {t('tags.noMatch', { query: search })}
          </p>
        ) : shouldVirtualize ? (
          <VirtualizedTagList
            tags={filteredTags}
            scrollRef={scrollRef}
            editingTag={editingTag}
            editValue={editValue}
            editInputRef={editInputRef}
            labels={rowLabels}
            onIconChange={handleIconChange}
            onStartRename={handleStartRename}
            onEditChange={setEditValue}
            onConfirmRename={handleConfirmRenameSync}
            onCancelRename={handleCancelRename}
            onColorTarget={setColorTarget}
            onMergeSource={setMergeSource}
            onDeleteTarget={setDeleteTarget}
          />
        ) : (
          filteredTags.map((tag) => {
            const isEditing = editingTag === tag.name
            return (
              <TagRow
                key={tag.name}
                tag={tag}
                isEditing={isEditing}
                editValue={isEditing ? editValue : ''}
                editInputRef={editInputRef}
                labels={rowLabels}
                onIconChange={handleIconChange}
                onStartRename={handleStartRename}
                onEditChange={setEditValue}
                onConfirmRename={handleConfirmRenameSync}
                onCancelRename={handleCancelRename}
                onColorTarget={setColorTarget}
                onMergeSource={setMergeSource}
                onDeleteTarget={setDeleteTarget}
              />
            )
          })
        )}
      </div>

      <p className="text-xs/4 text-muted-foreground pt-2">
        {t('tags.summary', { count: tags.length })}
      </p>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        {deleteTarget && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('tags.dialogs.deleteTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('tags.dialogs.deleteDescription', {
                  name: deleteTarget.name,
                  count: deleteTarget.count
                })}{' '}
                {t('tags.dialogs.deleteTasks', { tag: deleteTarget.name })}{' '}
                {tNotes('tagFields.settings.delete.bodyTagsStay', { tag: deleteTarget.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{tCommon('button.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => void handleConfirmDelete()}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {t('tags.actions.delete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>

      <Dialog open={!!mergeSource} onOpenChange={(open) => !open && setMergeSource(null)}>
        {mergeSource && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('tags.dialogs.mergeTitle')}</DialogTitle>
              <DialogDescription>
                {t('tags.dialogs.mergeRetags', { source: mergeSource })}{' '}
                {t('tags.dialogs.mergeBodyTagsStay', { source: mergeSource })}
              </DialogDescription>
            </DialogHeader>
            <div className="py-4 space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <TagIcon className="w-4 h-4 text-muted-foreground" />
                <span className="font-medium">{mergeSource}</span>
                <span className="text-muted-foreground">→</span>
              </div>
              <Select value={mergeTarget} onValueChange={setMergeTarget}>
                <SelectTrigger>
                  <SelectValue placeholder={t('tags.dialogs.targetPlaceholder')} />
                </SelectTrigger>
                <SelectContent className="max-h-60">
                  {mergeTargetOptions.map((tag) => (
                    <SelectItem key={tag.name} value={tag.name}>
                      {tag.name} ({tag.count})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setMergeSource(null)}>
                {tCommon('button.cancel')}
              </Button>
              <Button onClick={() => void handleConfirmMerge()} disabled={!mergeTarget}>
                {t('tags.actions.merge')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={!!colorTarget} onOpenChange={(open) => !open && setColorTarget(null)}>
        {colorTarget && (
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>{t('tags.dialogs.colorTitle', { name: colorTarget })}</DialogTitle>
            </DialogHeader>
            <div className="py-4 space-y-2">
              {COLOR_ROWS.map((row, rowIndex) => (
                // oxlint-disable-next-line react/no-array-index-key -- positional list without stable ids; items are never reordered
                <div key={rowIndex} className="flex gap-2 justify-center">
                  {row.map((colorName) => {
                    const clrs = TAG_COLORS[colorName]
                    const isSelected = colorTargetTag?.color === colorName

                    return (
                      <button
                        key={colorName}
                        type="button"
                        aria-label={colorName}
                        onClick={() => void handleColorChange(colorName)}
                        className={cn(
                          'w-7 h-7 rounded-full transition-all hover:scale-110',
                          'focus:outline-none',
                          isSelected &&
                            'ring-2 ring-foreground/50 ring-offset-2 ring-offset-background'
                        )}
                        style={{ backgroundColor: clrs.background }}
                        title={colorName}
                      />
                    )
                  })}
                  {rowIndex === COLOR_ROWS.length - 1 && (
                    <CustomColorSwatch
                      value={colorTargetTag?.color ?? ''}
                      onChange={(hex) => void handleColorChange(hex)}
                    />
                  )}
                </div>
              ))}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}
