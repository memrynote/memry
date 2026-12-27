/**
 * AttachmentPickerDialog — one surface for every "put a file here" command.
 *
 * `/image`, `/pdf`, `/media`, `/file` all mean the same thing: the user wants a
 * file in the note. Some of those files are already in the vault, so the picker
 * shows both routes in one list — upload a new one, or reference one that is
 * already stored. Referencing copies nothing: main hands back block props that
 * point at `attachments/<ownerNoteId>/<file>`, so the same PDF can sit in two
 * notes without a second blob and without a second upload (#2077).
 *
 * There is deliberately no separate "existing attachment" command. A command
 * per storage location asks the user to know where a file lives before they can
 * ask for it; the kind of file is the only thing they actually know.
 *
 * @module components/note/content-area/attachment-picker-dialog
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Rect } from '@tanstack/react-virtual'
import type { VaultAttachmentEntry } from '@memry/contracts/notes-api'
import { DEFAULT_IMAGE_PREVIEW_WIDTH } from '@memry/editor-schema/blocks'
import { useT } from '@memry/i18n/renderer'
import { notesService } from '@/services/notes-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { newFileDisplayProps } from './file-block-markers'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import {
  CMDK_VIRTUALIZE_THRESHOLD,
  resetElementScrollTop,
  useVirtualizedCmdkList
} from '@/components/ui/use-virtualized-cmdk'
import { Kbd } from '@/components/ui/kbd'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { File, FileCode, FileText, Image, Loader2, Music, Search, Upload, Video } from '@/lib/icons'

export const ATTACHMENT_VIRTUALIZE_THRESHOLD = CMDK_VIRTUALIZE_THRESHOLD
const ATTACHMENT_ROW_HEIGHT_PX = 36
const ATTACHMENT_LIST_PADDING_PX = 6
const ATTACHMENT_FALLBACK_SCROLL_MARGIN_PX = 96
const ATTACHMENT_INITIAL_RECT: Rect = { width: 560, height: 384 }
const UPLOAD_LEADING_VALUES: readonly string[] = ['__upload__']
const NO_LEADING_VALUES: readonly string[] = []

/**
 * What the caller is asking for. The kind narrows the vault list and the file
 * dialog's `accept`; it never changes what gets inserted, because an upload and
 * a reference produce the same two block types.
 */
export type AttachmentKind = 'image' | 'media' | 'pdf' | 'html' | 'file'

/** What main hands back for a picked attachment; the block props come from it. */
export interface InsertedAttachment {
  url: string
  name: string
  size: number
  mimeType: string
  type: 'image' | 'file'
  /** How a PDF should show; the dialog sets it from its embed/link choice. */
  display?: 'embed' | 'link'
}

/**
 * The BlockNote block for an attachment that is already in the vault.
 *
 * Lives here rather than in ContentArea so it can be tested without mounting
 * the editor, and written out rather than calling `createFileBlockContent`
 * because `file-block.tsx` pulls in react-pdf at module load — naming a block
 * type must not drag a PDF renderer in with it.
 */
export function buildInsertedAttachmentBlock(result: InsertedAttachment) {
  if (result.type === 'image') {
    return {
      type: 'image' as const,
      props: { url: result.url, caption: result.name, previewWidth: DEFAULT_IMAGE_PREVIEW_WIDTH }
    }
  }
  return {
    type: 'file' as const,
    props: {
      url: result.url,
      name: result.name,
      size: result.size,
      mimeType: result.mimeType,
      ...newFileDisplayProps(result.mimeType, result.display)
    }
  }
}

/**
 * Video containers the app accepts (#2190). Mirrors `ALLOWED_VIDEO_EXTENSIONS`
 * in `electron-final:src/main/vault/attachments.ts`, which is the source of truth
 * — the renderer cannot import from main.
 *
 * Only what Chromium plays without a transcode; `video/*` in the OS dialog
 * would let the user pick an `.avi` that attaches and then never plays.
 */
export const ALLOWED_VIDEO_EXTENSIONS = ['mp4', 'webm', 'mov']

const VIDEO_ACCEPT = 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov'

/**
 * Pick-time size ceiling, mirroring `MAX_FILE_SIZE` in main's attachments
 * module. Checked here too so an oversize video is refused before the bytes are
 * read into an upload, rather than after.
 */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024

/** The `accept` handed to the OS file dialog for each kind. */
export const ATTACHMENT_ACCEPT: Record<AttachmentKind, string | undefined> = {
  image: 'image/*',
  media: `image/*,audio/*,${VIDEO_ACCEPT}`,
  pdf: 'application/pdf,.pdf',
  html: 'text/html,.html,.htm',
  file: undefined
}

function fileExtension(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot === -1 ? '' : filename.slice(dot + 1).toLowerCase()
}

/**
 * Why a picked file cannot be attached, or `null` when it can.
 *
 * The OS dialog's `accept` is a filter, not a gate — a user can always switch
 * it to "All Files" — so the same rules are enforced here, where there is a
 * place to say what went wrong.
 */
export function describeAttachmentRejection(
  file: { name: string; size: number; type?: string },
  t: (key: string, vars?: Record<string, unknown>) => string
): string | null {
  const ext = fileExtension(file.name)
  const looksLikeVideo = (file.type ?? '').toLowerCase().startsWith('video/')
  if (looksLikeVideo && !ALLOWED_VIDEO_EXTENSIONS.includes(ext)) {
    return t('editor.attachmentPicker.unsupportedVideo', {
      formats: ALLOWED_VIDEO_EXTENSIONS.map((e) => `.${e}`).join(', ')
    })
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return t('editor.attachmentPicker.tooLarge', {
      limit: formatFileSize(MAX_ATTACHMENT_BYTES),
      size: formatFileSize(file.size)
    })
  }
  return null
}

/**
 * Whether a stored file belongs under this kind.
 *
 * Matched on the mime type rather than `entry.type`, which only ever says
 * `image` or `file` — a video and a spreadsheet are both `file` there, and
 * `/media` has to tell them apart.
 */
export function attachmentKindMatches(mimeType: string, kind: AttachmentKind): boolean {
  const mime = mimeType.toLowerCase()
  switch (kind) {
    case 'image':
      return mime.startsWith('image/')
    case 'media':
      return mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/')
    case 'pdf':
      return mime === 'application/pdf'
    case 'html':
      return mime === 'text/html'
    case 'file':
      return true
    default:
      return false
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function rowIcon(entry: VaultAttachmentEntry): React.ReactNode {
  const mime = entry.mimeType.toLowerCase()
  const className = 'h-4 w-4 shrink-0 text-muted-foreground'
  if (mime.startsWith('image/')) return <Image className={className} />
  if (mime.startsWith('video/')) return <Video className={className} />
  if (mime.startsWith('audio/')) return <Music className={className} />
  if (mime === 'application/pdf') return <FileText className={className} />
  if (mime === 'text/html') return <FileCode className={className} />
  return <File className={className} />
}

/** Stable key: the identity of a stored blob is its folder plus its name. */
export function attachmentKey(entry: { ownerNoteId: string; filename: string }): string {
  return `${entry.ownerNoteId}/${entry.filename}`
}

/** Case-insensitive match over what the row actually shows. */
export function filterVaultAttachments(
  entries: VaultAttachmentEntry[],
  query: string
): VaultAttachmentEntry[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return entries
  return entries.filter(
    (entry) =>
      entry.displayName.toLowerCase().includes(trimmed) ||
      (entry.ownerNoteTitle?.toLowerCase().includes(trimmed) ?? false)
  )
}

interface AttachmentRowContentProps {
  entry: VaultAttachmentEntry
}

function AttachmentRowContent({ entry }: AttachmentRowContentProps) {
  return (
    <>
      {rowIcon(entry)}
      <span className="truncate" title={entry.displayName}>
        {entry.displayName}
      </span>
      <span className="ms-auto shrink-0 ps-3 text-xs text-muted-foreground">
        {entry.ownerNoteTitle
          ? `${entry.ownerNoteTitle} · ${formatFileSize(entry.size)}`
          : formatFileSize(entry.size)}
      </span>
    </>
  )
}

interface VirtualizedAttachmentRowsProps {
  entries: readonly VaultAttachmentEntry[]
  uploading: boolean
  selectedValue: string
  resetKey: string
  resetScrollOnMount: boolean
  groupRef: React.RefObject<HTMLDivElement | null>
  onPick: (entry: VaultAttachmentEntry) => void
}

function VirtualizedAttachmentRows({
  entries,
  uploading,
  selectedValue,
  resetKey,
  resetScrollOnMount,
  groupRef,
  onPick
}: VirtualizedAttachmentRowsProps) {
  const getItemKey = useCallback((entry: VaultAttachmentEntry) => attachmentKey(entry), [])

  const { containerRef, virtualizer } = useVirtualizedCmdkList({
    items: entries,
    getItemValue: attachmentKey,
    getItemKey,
    leadingValues: uploading ? NO_LEADING_VALUES : UPLOAD_LEADING_VALUES,
    rowHeightPx: ATTACHMENT_ROW_HEIGHT_PX,
    listPaddingPx: ATTACHMENT_LIST_PADDING_PX,
    fallbackScrollMarginPx: ATTACHMENT_FALLBACK_SCROLL_MARGIN_PX,
    initialRect: ATTACHMENT_INITIAL_RECT,
    resetKey,
    resetScrollOnMount,
    selectedValue,
    groupRef
  })

  return (
    <div
      ref={containerRef}
      data-testid="attachment-picker-virtual"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const entry = entries[virtualRow.index]
        if (!entry) return null
        const key = attachmentKey(entry)
        return (
          <div
            key={key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <CommandItem
              value={key}
              onSelect={() => onPick(entry)}
              aria-setsize={entries.length}
              aria-posinset={virtualRow.index + 1}
              className="h-9 gap-2.5 px-2"
              data-testid="attachment-picker-row"
            >
              <AttachmentRowContent entry={entry} />
            </CommandItem>
          </div>
        )
      })}
    </div>
  )
}

export interface AttachmentPickerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The note that will carry the new block. */
  noteId: string
  /** Narrows the vault list and the OS dialog's file filter. */
  kind: AttachmentKind
  /** Settings default for the PDF embed/link choice. */
  defaultPdfDisplay?: 'embed' | 'link'
  /** Called with the resolved block props once a file is chosen or uploaded. */
  onInsert: (result: InsertedAttachment) => void
}

export function AttachmentPickerDialog({
  open,
  onOpenChange,
  noteId,
  kind,
  defaultPdfDisplay = 'embed',
  onInsert
}: AttachmentPickerDialogProps) {
  const { t } = useT('notes')
  const [entries, setEntries] = useState<VaultAttachmentEntry[]>([])
  const [query, setQuery] = useState('')
  const [selectedValue, setSelectedValue] = useState('__upload__')
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [display, setDisplay] = useState<'embed' | 'link'>(defaultPdfDisplay)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const vaultGroupRef = useRef<HTMLDivElement | null>(null)

  // Reopening — even on the same note — flips `loading` back on during render
  // rather than from an effect, the way NoteAttachmentsDialog does.
  const openKey = open ? `${noteId}:${kind}` : null
  const [loadedKey, setLoadedKey] = useState(openKey)
  if (openKey !== loadedKey) {
    setLoadedKey(openKey)
    if (openKey !== null) {
      setLoading(true)
      setQuery('')
      setSelectedValue('__upload__')
      setDisplay(defaultPdfDisplay)
    }
  }

  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    notesService
      .listVaultAttachments()
      .then((rows) => {
        if (!cancelled) setEntries(rows)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setEntries([])
        toast.error(extractErrorMessage(err, t('editor.attachmentPicker.loadFailed')))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // `t` is not identity-stable across renders; the dialog reloads on open only.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [open])

  const kindMatched = useMemo(
    () => entries.filter((entry) => attachmentKindMatches(entry.mimeType, kind)),
    [entries, kind]
  )

  const visible = useMemo(() => filterVaultAttachments(kindMatched, query), [kindMatched, query])

  const isVirtualized = visible.length > ATTACHMENT_VIRTUALIZE_THRESHOLD
  const resetKey = `${noteId}:${kind}:${query}`
  const [mountMeta, setMountMeta] = useState({
    resetKey,
    wasVirtualized: isVirtualized,
    resetOnVirtualMount: false
  })
  if (mountMeta.resetKey !== resetKey || mountMeta.wasVirtualized !== isVirtualized) {
    setMountMeta({
      resetKey,
      wasVirtualized: isVirtualized,
      resetOnVirtualMount:
        mountMeta.resetKey !== resetKey && !mountMeta.wasVirtualized && isVirtualized
    })
  }

  const prevResetKeyRef = useRef(resetKey)
  useLayoutEffect(() => {
    if (prevResetKeyRef.current === resetKey) return
    prevResetKeyRef.current = resetKey
    resetElementScrollTop(vaultGroupRef.current?.closest<HTMLElement>('[cmdk-list]'))
  }, [resetKey])

  const pick = useCallback(
    async (entry: VaultAttachmentEntry) => {
      try {
        const result = await notesService.insertExistingAttachment(
          noteId,
          entry.ownerNoteId,
          entry.filename
        )
        onInsert(display === 'link' ? { ...result, display } : result)
        onOpenChange(false)
      } catch (err) {
        toast.error(extractErrorMessage(err, t('editor.attachmentPicker.insertFailed')))
      }
    },
    [noteId, display, onInsert, onOpenChange, t]
  )

  const upload = useCallback(
    async (file: File) => {
      const rejection = describeAttachmentRejection(file, t)
      if (rejection) {
        toast.error(rejection)
        return
      }
      setUploading(true)
      try {
        const result = await notesService.uploadAttachment(noteId, file)
        if (!result.success || !result.path) {
          throw new Error(result.error ?? t('editor.attachmentPicker.uploadFailed'))
        }
        onInsert({
          url: result.path,
          name: result.name ?? file.name,
          size: result.size ?? file.size,
          mimeType: result.mimeType ?? file.type,
          type: result.type ?? 'file',
          ...(display === 'link' && { display })
        })
        onOpenChange(false)
      } catch (err) {
        toast.error(extractErrorMessage(err, t('editor.attachmentPicker.uploadFailed')))
      } finally {
        setUploading(false)
      }
    },
    [noteId, display, onInsert, onOpenChange, t]
  )

  const title = t(`editor.attachmentPicker.title.${kind}`)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* A command palette, not a form: no padding, no visible header, and the
          stock corner close button hidden — `esc` is spelled out in the footer
          and an X floating over the search row reads as chrome on every
          platform. The title stays for screen readers. */}
      <DialogContent
        className="max-w-xl gap-0 overflow-hidden p-0 [&>button]:hidden"
        data-testid="attachment-picker-dialog"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <Command
          shouldFilter={false}
          value={selectedValue}
          onValueChange={setSelectedValue}
          className="bg-transparent"
        >
          <div className="flex items-center gap-2.5 border-b px-3.5" data-cmdk-input-wrapper="">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <input
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- input opens inside a popover/dialog the user just invoked, so focus must land here
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setSelectedValue(uploading ? '' : '__upload__')
              }}
              placeholder={t(`editor.attachmentPicker.placeholder.${kind}`)}
              className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              data-testid="attachment-picker-search"
            />
          </div>

          <CommandList className="max-h-[min(24rem,60vh)] px-1.5 py-1.5">
            <CommandGroup
              heading={t('editor.attachmentPicker.addHeading')}
              className="p-0 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
            >
              <CommandItem
                value="__upload__"
                disabled={uploading}
                onSelect={() => fileInputRef.current?.click()}
                className="h-9 gap-2.5 px-2"
                data-testid="attachment-picker-upload"
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
                ) : (
                  <Upload className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">
                  {uploading
                    ? t('editor.attachmentPicker.uploading')
                    : t(`editor.attachmentPicker.upload.${kind}`)}
                </span>
              </CommandItem>
            </CommandGroup>

            <CommandGroup
              ref={vaultGroupRef}
              heading={t('editor.attachmentPicker.vaultHeading')}
              className="p-0 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
            >
              {isVirtualized ? (
                <VirtualizedAttachmentRows
                  entries={visible}
                  uploading={uploading}
                  selectedValue={selectedValue}
                  resetKey={resetKey}
                  resetScrollOnMount={mountMeta.resetOnVirtualMount}
                  groupRef={vaultGroupRef}
                  onPick={(entry) => void pick(entry)}
                />
              ) : (
                visible.map((entry) => (
                  <CommandItem
                    key={attachmentKey(entry)}
                    value={attachmentKey(entry)}
                    onSelect={() => void pick(entry)}
                    className="h-9 gap-2.5 px-2"
                    data-testid="attachment-picker-row"
                  >
                    <AttachmentRowContent entry={entry} />
                  </CommandItem>
                ))
              )}
            </CommandGroup>

            {/* Not cmdk's `CommandEmpty`: with `shouldFilter={false}` the
                always-present upload row keeps its item count above zero, so it
                would never render. */}
            {!loading && visible.length === 0 && (
              <p
                className="px-2 py-5 text-center text-sm text-muted-foreground"
                data-testid="attachment-picker-empty"
              >
                {query
                  ? t('editor.attachmentPicker.noMatches')
                  : t(`editor.attachmentPicker.empty.${kind}`)}
              </p>
            )}
          </CommandList>

          {kind === 'pdf' && (
            <div
              className="flex items-center gap-2 border-t px-3.5 py-2 text-xs text-muted-foreground"
              data-testid="attachment-picker-display"
            >
              <span>{t('editor.attachmentPicker.display.label')}</span>
              <ToggleGroup
                type="single"
                size="sm"
                value={display}
                onValueChange={(value) => {
                  if (value === 'embed' || value === 'link') setDisplay(value)
                }}
                aria-label={t('editor.attachmentPicker.display.label')}
              >
                <ToggleGroupItem value="embed" className="h-6 px-2 text-xs">
                  {t('editor.attachmentPicker.display.embed')}
                </ToggleGroupItem>
                <ToggleGroupItem value="link" className="h-6 px-2 text-xs">
                  {t('editor.attachmentPicker.display.link')}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          )}

          <div className="flex items-center gap-3 border-t px-3.5 py-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Kbd>{'\u2191'}</Kbd>
              <Kbd>{'\u2193'}</Kbd>
              {t('editor.attachmentPicker.hint.navigate')}
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>{'\u21b5'}</Kbd>
              {t('editor.attachmentPicker.hint.insert')}
            </span>
            <span className="ms-auto flex items-center gap-1.5">
              <Kbd>{'esc'}</Kbd>
              {t('editor.attachmentPicker.hint.close')}
            </span>
          </div>
        </Command>

        {/* The OS dialog is opened from here so no native "Choose File" control
            is ever rendered — that widget is styled by the platform and looks
            like three different buttons on macOS, Windows and Linux. */}
        <input
          ref={fileInputRef}
          type="file"
          accept={ATTACHMENT_ACCEPT[kind]}
          className="hidden"
          data-testid="attachment-picker-file-input"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void upload(file)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
