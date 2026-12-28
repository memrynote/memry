/**
 * FileBlock - Custom BlockNote block for file attachments with inline PDF preview.
 * Lazily loads react-pdf + pdf.js only when a PDF embed block actually mounts.
 *
 * @module components/note/content-area/file-block
 */

import { lazy, Suspense, useCallback } from 'react'
import { createReactBlockSpec } from '@blocknote/react'
import { fileBlockConfig } from '@memry/editor-schema/blocks'
import { FileText, File, FileAudio, FileVideo, Download, Upload, Loader2 } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { toMediaUrl } from '@/lib/memry-file-url'
import { cn } from '@/lib/utils'
import { useSync } from '@/contexts/sync-context'
import { useT } from '@memry/i18n/renderer'
import { useResolvedFileUrl } from './note-file-url-context'
import { MissingAttachmentCard, useAttachmentPresence } from './missing-attachment-card'
import { AttachmentBlockContextMenu, AttachmentMenuButton } from './attachment-block-menu'
import type { FileBlockProps } from './file-block-markers'
import { HtmlPreview, toHtmlEmbedUrl } from './html-embed-preview'
import { PdfLink } from './pdf-link'

const LazyPdfPreview = lazy(() => import('./pdf-preview'))

export { parseFileBlockMarker, serializeFileBlock } from './file-block-markers'
export type { FileBlockProps } from './file-block-markers'

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Format file size for display
 */
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Get file icon based on MIME type
 */
function getFileIcon(mimeType: string): React.ReactNode {
  if (mimeType === 'application/pdf') {
    return <FileText className="h-5 w-5 text-red-500" />
  }
  if (mimeType.startsWith('application/vnd.ms-') || mimeType.includes('officedocument')) {
    return <FileText className="h-5 w-5 text-blue-500" />
  }
  if (mimeType === 'text/plain' || mimeType === 'text/markdown') {
    return <FileText className="h-5 w-5 text-gray-500" />
  }
  if (mimeType.startsWith('video/')) {
    return <FileVideo className="h-5 w-5 text-purple-500" />
  }
  return <File className="h-5 w-5 text-gray-500" />
}

const PDF_LOADING_INDICATOR = (
  <div className="flex h-48 items-center justify-center">
    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
  </div>
)

// ============================================================================
// Sync Progress Overlay
// ============================================================================

interface SyncProgressOverlayProps {
  progress: number
  status: string
  direction: 'upload' | 'download'
}

function SyncProgressOverlay({
  progress,
  status,
  direction
}: SyncProgressOverlayProps): React.ReactNode {
  const { t } = useT('notes')
  const upload = direction === 'upload'
  const Icon = upload ? Upload : Download
  const label =
    status === 'completed'
      ? upload
        ? t('phaseF.componentsNoteContentAreaFileBlock.uploadDone')
        : t('phaseF.componentsNoteContentAreaFileBlock.downloadDone')
      : status === 'failed'
        ? t('phaseF.componentsNoteContentAreaFileBlock.transferFailed')
        : upload
          ? status === 'encrypting'
            ? t('phaseF.componentsNoteContentAreaFileBlock.encryptProgress', { percent: progress })
            : status === 'hashing'
              ? t('phaseF.componentsNoteContentAreaFileBlock.hashProgress', { percent: progress })
              : t('phaseF.componentsNoteContentAreaFileBlock.uploadProgress', { percent: progress })
          : t('phaseF.componentsNoteContentAreaFileBlock.downloadProgress', { percent: progress })

  return (
    <div className="absolute inset-x-0 bottom-0 bg-background/80 backdrop-blur-sm px-3 py-1.5 border-t border-border">
      <div className="flex items-center gap-2 text-xs">
        <Icon className="h-3 w-3 text-muted-foreground" />
        <div className="flex-1 min-w-0">
          <div className="h-1 rounded-full bg-muted overflow-hidden">
            <div
              className={cn(
                'h-full rounded-full transition-all duration-300',
                status === 'completed' && 'bg-green-500',
                status === 'failed' && 'bg-red-500',
                status !== 'completed' && status !== 'failed' && 'bg-primary'
              )}
              style={{ width: `${Math.min(100, progress)}%` }}
            />
          </div>
        </div>
        <span className="tabular-nums text-muted-foreground whitespace-nowrap">{label}</span>
      </div>
    </div>
  )
}

/**
 * The entry whose key, the vault-relative file main names on a progress event
 * (`attachments/<noteId>/<storedFilename>`), is the end of `filePath`.
 */
function findTransfer<T>(entries: Record<string, T> | null, filePath: string | null) {
  if (!entries || !filePath) return undefined
  const path = filePath.replaceAll('\\', '/')
  return Object.entries(entries).find(([key]) => path.endsWith(`/${key}`))?.[1]
}

/** The sync transfer currently moving the attachment at `filePath`, this device's path of it. */
function useAttachmentTransfer(filePath: string | null) {
  const { state } = useSync()
  const uploadEntry = findTransfer(state.uploadProgress, filePath)
  const downloadEntry = findTransfer(state.downloadProgress, filePath)
  const transferDirection: 'upload' | 'download' = uploadEntry ? 'upload' : 'download'
  return { activeTransfer: uploadEntry ?? downloadEntry, transferDirection }
}

type AttachmentTransfer = ReturnType<typeof useAttachmentTransfer>

// ============================================================================
// Generic File Preview Component
// ============================================================================

interface FilePreviewProps {
  url: string
  name: string
  size: number
  mimeType: string
  /** The attachment "⋯" menu button. */
  menu?: React.ReactNode
  transfer: AttachmentTransfer
}

function FilePreview({ url, name, size, mimeType, menu, transfer }: FilePreviewProps) {
  const { t: tPhaseF } = useT('notes')
  const { activeTransfer, transferDirection } = transfer

  return (
    <div className="file-attachment relative flex items-center gap-3 rounded-md border border-border bg-muted/30 p-3">
      {getFileIcon(mimeType)}
      <div className="flex-1 min-w-0">
        <p className="truncate font-medium text-sm">{name}</p>
        <p className="text-xs text-muted-foreground">{formatFileSize(size)}</p>
      </div>
      <Button variant="ghost" size="sm" asChild className="h-8">
        <a href={url} download={name}>
          <Download className="me-1 h-4 w-4" />

          {tPhaseF('phaseF.componentsNoteContentAreaFileBlock.download2')}
        </a>
      </Button>
      {menu}
      {activeTransfer && activeTransfer.status !== 'completed' && (
        <SyncProgressOverlay
          progress={activeTransfer.progress}
          status={activeTransfer.status}
          direction={transferDirection}
        />
      )}
    </div>
  )
}

function AudioPreview({ url, name, menu, transfer }: FilePreviewProps) {
  const { activeTransfer, transferDirection } = transfer

  return (
    <div className="file-audio relative rounded-md border border-border bg-muted/30 p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <FileAudio className="h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{name}</p>
          </div>
        </div>
        <audio
          controls
          preload="metadata"
          src={toMediaUrl(url)}
          aria-label={name}
          className="h-9 w-full min-w-0 sm:max-w-xs"
        >
          <track kind="captions" />
        </audio>
        {menu}
      </div>
      {activeTransfer && activeTransfer.status !== 'completed' && (
        <SyncProgressOverlay
          progress={activeTransfer.progress}
          status={activeTransfer.status}
          direction={transferDirection}
        />
      )}
    </div>
  )
}

/**
 * Inline video player (#2190).
 *
 * The element streams from the `memry-file://` protocol handler, which answers
 * Range requests, so seeking never pulls the whole file into memory — which is
 * the constraint that rules out a data URL for a 100MB attachment.
 *
 * `preload="metadata"` on purpose: a note with several videos should cost a few
 * header reads on open, not a full download of each.
 */
function VideoPreview({ url, name, mimeType, menu, transfer }: FilePreviewProps) {
  const { activeTransfer, transferDirection } = transfer

  return (
    <div className="file-video relative rounded-md border border-border bg-muted/30 p-2">
      <video
        controls
        preload="metadata"
        src={toMediaUrl(url)}
        data-testid="video-embed"
        aria-label={name}
        className="max-h-[60vh] w-full rounded bg-black"
      >
        <source src={toMediaUrl(url)} type={mimeType} />
        <track kind="captions" />
      </video>
      <div className="mt-2 flex items-center gap-2">
        <FileVideo className="h-4 w-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{name}</p>
        {menu}
      </div>
      {activeTransfer && activeTransfer.status !== 'completed' && (
        <SyncProgressOverlay
          progress={activeTransfer.progress}
          status={activeTransfer.status}
          direction={transferDirection}
        />
      )}
    </div>
  )
}

// ============================================================================
// FileBlock Spec
// ============================================================================

/**
 * Custom BlockNote block for file attachments.
 * Shows inline PDF preview for PDFs, download card for other files.
 * Returns a factory function - call it when adding to schema: `file: createFileBlock()`
 */
interface FileBlockEditor {
  updateBlock: (block: unknown, update: { props: Record<string, unknown> }) => void
}

function isFileBlockEditor(editor: unknown): editor is FileBlockEditor {
  return (
    typeof editor === 'object' &&
    editor !== null &&
    'updateBlock' in editor &&
    typeof editor.updateBlock === 'function'
  )
}

// No `contentRef`: BlockNote 0.54 stopped handing one to a block declared
// `content: "none"`, which this one is.
function FileBlockRender({
  block,
  editor
}: {
  block: {
    props: {
      url: string
      name: string
      size: number
      mimeType: string
      width?: number
      height?: number
      align?: 'left' | 'center' | 'right'
      display?: 'embed' | 'link'
    }
  }
  editor: unknown
}) {
  const { t: tPhaseF } = useT('notes')
  const { url, name, size, mimeType, width, height, align } = block.props
  const fileEditor = isFileBlockEditor(editor) ? editor : undefined
  const isPdf = mimeType === 'application/pdf'
  // Only `link` is stored; a block with no prop is an older one and stays the viewer.
  const isPdfLink = isPdf && block.props.display === 'link'
  const isAudio = mimeType.startsWith('audio/')
  const isVideo = mimeType.startsWith('video/')
  const isHtml = mimeType === 'text/html'

  // Attachments are stored as a note-relative ref (`../attachments/…`) or a
  // mobile root-relative ref (`attachments/<noteId>/…`), both of which the
  // browser would resolve against the renderer's own base URL. The result is
  // for rendering only — writing it back to `block.props` would put this
  // machine's vault path into the note's markdown.
  const resolvedUrl = useResolvedFileUrl(url)
  const presence = useAttachmentPresence(url)
  const transfer = useAttachmentTransfer(presence.absolutePath)
  const { activeTransfer } = transfer

  // Persist the user-chosen PDF width + crop height to the block props
  // (round-trips to the vault marker via serializeFileBlock). Declared before
  // the early return to keep hook order stable.
  const handleResize = useCallback(
    (nextWidth: number, nextHeight: number) => {
      fileEditor?.updateBlock(block, {
        props: { ...block.props, width: nextWidth, height: nextHeight }
      })
    },
    [fileEditor, block]
  )

  const handleAlign = useCallback(
    (nextAlign: 'left' | 'center' | 'right') => {
      fileEditor?.updateBlock(block, { props: { ...block.props, align: nextAlign } })
    },
    [fileEditor, block]
  )

  const handleDisplayChange = useCallback(
    (next: 'embed' | 'link') => {
      fileEditor?.updateBlock(block, { props: { ...block.props, display: next } })
    },
    [fileEditor, block]
  )

  // The file on disk is already renamed when this runs (#1714); writing the new
  // ref into the block is what records the rename in the note — and what carries
  // it to the other devices, which rename their own copy from the body change.
  const handleRenamed = useCallback(
    (next: { url: string; name: string }) => {
      fileEditor?.updateBlock(block, { props: { ...block.props, url: next.url, name: next.name } })
    },
    [fileEditor, block]
  )

  // Don't render if no URL
  if (!url) {
    return (
      <div className="file-block-empty p-2 text-muted-foreground text-sm">
        {tPhaseF('phaseF.componentsNoteContentAreaFileBlock.noFileAttached')}
      </div>
    )
  }

  // Still resolving a note-relative ref: render the frame without a target
  // rather than letting the viewer fetch the unresolved path and latch its
  // load error.
  if (resolvedUrl === null) {
    return <div className="file-block my-2" contentEditable={false} />
  }

  // The raw stored url goes to the menu, never `resolvedUrl` — main re-resolves
  // and validates it against the vault itself.
  const pdfDisplay = isPdf
    ? { value: isPdfLink ? ('link' as const) : ('embed' as const), onChange: handleDisplayChange }
    : undefined
  const menuButton = (
    <AttachmentMenuButton url={url} name={name} onRenamed={handleRenamed} pdfDisplay={pdfDisplay} />
  )
  const htmlSrc = isHtml ? toHtmlEmbedUrl(resolvedUrl) : null

  // The file is gone from disk and self-heal found no unique match: name the
  // expected file so the user can repair the rename by hand (#1713).
  if (presence.missing) {
    return (
      <AttachmentBlockContextMenu
        url={url}
        name={name}
        onRenamed={handleRenamed}
        pdfDisplay={pdfDisplay}
      >
        {/* A file not on this device yet may be downloading: its progress goes over the card. */}
        <div className="file-block relative my-2" contentEditable={false}>
          <MissingAttachmentCard
            name={name}
            expectedFilename={presence.expectedFilename}
            menu={menuButton}
          />
          {activeTransfer && activeTransfer.status !== 'completed' && (
            <SyncProgressOverlay
              progress={activeTransfer.progress}
              status={activeTransfer.status}
              direction={transfer.transferDirection}
            />
          )}
        </div>
      </AttachmentBlockContextMenu>
    )
  }

  return (
    <AttachmentBlockContextMenu
      url={url}
      name={name}
      onRenamed={handleRenamed}
      pdfDisplay={pdfDisplay}
    >
      {/* `.bn-block-content` is a flex row, so this div is sized to its
          content. The PDF and HTML embeds measure their column from inside it
          and need the full width, or they could only ever shrink and never
          align. */}
      <div
        className={cn('file-block my-2', ((isPdf && !isPdfLink) || htmlSrc) && 'w-full')}
        contentEditable={false}
      >
        {isPdfLink ? (
          <PdfLink url={url} name={name} menu={menuButton} />
        ) : isPdf ? (
          <Suspense fallback={PDF_LOADING_INDICATOR}>
            <LazyPdfPreview
              // Keyed by URL so a changed one rebuilds the preview from scratch. A
              // load error is otherwise terminal — the red card survives for as long
              // as the block is mounted, and the editor does not unmount when the
              // note is closed, so an attachment that synced in a moment later
              // stayed invisible until the app was restarted. The URL is what
              // changes when this note's attachments land (see `attachment-revision`).
              key={resolvedUrl}
              url={resolvedUrl}
              name={name}
              width={width ?? 0}
              height={height ?? 0}
              align={align ?? 'left'}
              onResize={handleResize}
              onAlign={handleAlign}
              menu={menuButton}
            />
          </Suspense>
        ) : htmlSrc ? (
          <HtmlPreview
            src={htmlSrc}
            name={name}
            width={width ?? 0}
            height={height ?? 0}
            align={align ?? 'left'}
            onResize={handleResize}
            onAlign={handleAlign}
            menu={menuButton}
          />
        ) : isVideo ? (
          <VideoPreview
            url={resolvedUrl}
            name={name}
            size={size}
            mimeType={mimeType}
            menu={menuButton}
            transfer={transfer}
          />
        ) : isAudio ? (
          <AudioPreview
            url={resolvedUrl}
            name={name}
            size={size}
            mimeType={mimeType}
            menu={menuButton}
            transfer={transfer}
          />
        ) : (
          <FilePreview
            url={resolvedUrl}
            name={name}
            size={size}
            mimeType={mimeType}
            menu={menuButton}
            transfer={transfer}
          />
        )}
      </div>
    </AttachmentBlockContextMenu>
  )
}

/**
 * What the file panel's picker offers, and what the paste/drop handler treats
 * as file-block material.
 *
 * Mirrors `ALLOWED_IMAGE_EXTENSIONS` + `ALLOWED_FILE_EXTENSIONS` in
 * `electron-final:src/main/vault/attachments.ts`, which is the source of truth —
 * the renderer cannot import from main, so the list is restated here. Without
 * it BlockNote's picker accepts every file type and lets the user choose
 * something the main process then rejects.
 *
 * Extensions, not mime globs, on purpose: `image/*` here would compete with the
 * built-in `image` block for pasted images.
 */
export const FILE_BLOCK_ACCEPT = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.txt',
  '.md',
  // Video (#2190) — only the containers Chromium can actually play.
  '.mp4',
  '.webm',
  '.mov',
  // HTML (#1872) — embedded in a sandboxed frame.
  '.html',
  '.htm'
]

// Type/props/content come from the shared config so this block and the main
// process's headless twin cannot disagree. `file` is the one that shadows a
// BlockNote DEFAULT block: before the config was shared, main built the default
// spec and silently dropped size/mimeType/width/height/align on the way to disk.
export const createFileBlock = createReactBlockSpec(fileBlockConfig, {
  meta: { fileBlockAccept: FILE_BLOCK_ACCEPT },
  render: FileBlockRender
})

// ============================================================================
// File Block Serialization Helpers
// ============================================================================

/**
 * Create a FileBlock content object for insertion
 */
export function createFileBlockContent(props: FileBlockProps) {
  return {
    type: 'file' as const,
    props
  }
}
