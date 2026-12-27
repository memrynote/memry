/* oxlint-disable typescript/no-explicit-any */

import { useCallback, useEffect } from 'react'
import { notesService } from '@/services/notes-service'
import { createFileBlockContent } from '../file-block'
import { newFileDisplayProps } from '../file-block-markers'
import type { DropTarget } from '../drop-target-utils'
import { createLogger } from '@/lib/logger'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { toast } from 'sonner'
import { getI18n } from 'react-i18next'
import { extractErrorMessage } from '@/lib/ipc-error'
import { toMemryFileUrl } from '@/lib/memry-file-url'
import { noteRelativeRef } from '@/lib/resolve-note-relative-url'
import {
  MEMRY_NOTE_DRAG_MIME,
  MEMRY_PDF_HIGHLIGHT_DRAG_MIME,
  readPdfHighlightDragData,
  readTabDragData
} from '@/lib/drag-mime'
import { createPdfHighlightBlockContent } from '@/components/pdf-annotations/pdf-highlight-block-codec'
import { createWikiLinkInlineContent } from '../wiki-link'
import { DEFAULT_IMAGE_PREVIEW_WIDTH } from '@memry/editor-schema/blocks'
import { commands } from '../../../../../../generated/bindings'

const log = createLogger('Hook:EditorFileUpload')

// A rejected drop used to be log-only: the file simply never appeared and the
// user was left guessing. The reasons are ones users hit (over the size cap, an
// extension the vault does not accept), so they have to be said out loud.
function reportUploadFailure(error: unknown): void {
  const t = getI18n().getFixedT(null, 'notes')
  toast.error(extractErrorMessage(error, t('editor.upload.failed')))
}

const IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/svg+xml'
])

export function isImageFile(file: File): boolean {
  return IMAGE_TYPES.has(file.type.toLowerCase())
}

interface EditorFileUploadParams {
  editor: any
  noteId?: string
  noteLocalOnly?: boolean
  editable?: boolean
  containerRef: React.RefObject<HTMLDivElement | null>
  noteIdRef: React.RefObject<string | undefined>
  dropTarget: DropTarget | null
  onDragReset: () => void
  /**
   * The note's own vault-relative path, so a dropped vault file can be
   * referenced relative to it. Resolves to undefined when the note is not in
   * the index, which drops the embed back to an absolute URL.
   */
  fetchNotePath: () => Promise<string | undefined>
  /** The Settings default for a PDF that arrives by drop (#2517). */
  pdfDisplay?: 'embed' | 'link'
  /** A PDF block was just inserted by a drop; the caller offers Embedded / Link. */
  onPdfInserted?: (blockId: string) => void
}

interface EditorFileUploadResult {
  uploadFile: (file: File) => Promise<string>
  handleNonImageDrop: (e: React.DragEvent) => Promise<boolean>
  handleInternalItemDrop: (dataTransfer: DataTransfer) => Promise<void>
  pasteClipboardFiles: () => Promise<void>
}

/** A file saved to the note's attachments folder, as its block shows it. */
interface InsertedFile {
  path: string
  name: string
  size: number
  mimeType: string
  type?: 'image' | 'file'
}

export function useEditorFileUpload({
  editor,
  noteId,
  noteLocalOnly = false,
  editable,
  containerRef,
  noteIdRef,
  dropTarget,
  onDragReset,
  fetchNotePath,
  pdfDisplay,
  onPdfInserted
}: EditorFileUploadParams): EditorFileUploadResult {
  const uploadFile = useCallback(
    async (file: File): Promise<string> => {
      const currentNoteId = noteIdRef.current
      if (!currentNoteId) {
        throw new Error('Cannot upload: no note selected')
      }

      const result = await notesService.uploadAttachment(currentNoteId, file)
      if (!result.success || !result.path) {
        throw new Error(result.error || 'Upload failed')
      }

      return result.path
    },
    [noteIdRef]
  )

  /** Inserts the block of a saved file next to `referenceBlockId` and returns the block's id. */
  const insertFileBlock = useCallback(
    (file: InsertedFile, referenceBlockId: string, placement: 'before' | 'after'): string => {
      if (file.type === 'image') {
        const [inserted] = editor.insertBlocks(
          [
            {
              type: 'image',
              props: {
                url: file.path,
                caption: file.name,
                previewWidth: DEFAULT_IMAGE_PREVIEW_WIDTH
              }
            }
          ],
          referenceBlockId,
          placement
        )
        return inserted.id
      }
      const [inserted] = editor.insertBlocks(
        [
          createFileBlockContent({
            url: file.path,
            name: file.name,
            size: file.size,
            mimeType: file.mimeType,
            ...newFileDisplayProps(file.mimeType, pdfDisplay)
          })
        ],
        referenceBlockId,
        placement
      )
      if (file.mimeType === 'application/pdf') onPdfInserted?.(inserted.id)
      return inserted.id
    },
    [editor, pdfDisplay, onPdfInserted]
  )

  const handleNonImageDrop = useCallback(
    async (e: React.DragEvent) => {
      const files = Array.from(e.dataTransfer.files)
      const nonImageFiles = files.filter((f) => !isImageFile(f))

      if (nonImageFiles.length === 0) {
        return false
      }

      e.preventDefault()
      e.stopPropagation()

      const insertTarget = dropTarget
      onDragReset()

      if (!noteId) {
        log.warn('Cannot upload attachment: no noteId provided')
        return true
      }

      if (!editable) return true

      let referenceBlockId: string
      let placement: 'before' | 'after' = 'after'

      if (insertTarget) {
        referenceBlockId = insertTarget.blockId
        placement = insertTarget.position
      } else {
        referenceBlockId = editor.getTextCursorPosition().block.id
      }

      for (const file of files) {
        try {
          const result = await notesService.uploadAttachment(noteId, file)

          if (!result.success) {
            log.error('Upload failed', result.error)
            trackRendererError(
              'editor_attachment_upload',
              new Error(result.error || 'Upload failed')
            )
            reportUploadFailure(result.error)
            continue
          }

          if (result.path) {
            insertFileBlock(
              {
                path: result.path,
                name: result.name || file.name,
                size: result.size || file.size,
                mimeType: result.mimeType || file.type,
                type: result.type
              },
              referenceBlockId,
              placement
            )
          }

          placement = 'after'
        } catch (error) {
          log.error('Failed to upload file', file.name, error)
          trackRendererError('editor_attachment_upload', error)
          reportUploadFailure(error)
        }
      }

      return true
    },
    [noteId, editable, editor, dropTarget, onDragReset, insertFileBlock]
  )

  // WebKitGTK hands the page no file a Linux file manager copied (`hidesOsFiles`), so the shell
  // reads the clipboard and saves the files. They go after the cursor's block, in clipboard order,
  // and take the place of an empty paragraph as BlockNote's own file paste does.
  const pasteClipboardFiles = useCallback(async (): Promise<void> => {
    const currentNoteId = noteIdRef.current
    if (!currentNoteId || !editable) return
    try {
      const { saved, failed } = await commands.notesPasteClipboardFiles(currentNoteId)
      for (const message of failed) reportUploadFailure(message)
      if (saved.length === 0 && failed.length === 0) {
        log.warn('the pasted clipboard names no file the app can read')
        toast.error(getI18n().getFixedT(null, 'notes')('editor.paste.filesUnreadable'))
        return
      }
      const cursorBlock = editor.getTextCursorPosition().block
      let referenceBlockId: string = cursorBlock.id
      for (const file of saved) {
        referenceBlockId = insertFileBlock(file, referenceBlockId, 'after')
      }
      const isEmptyParagraph =
        cursorBlock.type === 'paragraph' &&
        (!Array.isArray(cursorBlock.content) || cursorBlock.content.length === 0)
      if (saved.length > 0 && isEmptyParagraph) editor.removeBlocks([cursorBlock.id])
    } catch (error) {
      log.error('Failed to paste the copied files', error)
      trackRendererError('editor_attachment_upload', error)
      reportUploadFailure(error)
    }
  }, [noteIdRef, editable, editor, insertFileBlock])

  // Embed a file-type item dragged out of the left sidebar. Unlike an OS file
  // drop, the bytes already live in the vault, so we reference the item where it
  // already is instead of copying into attachments/.
  const handleInternalItemDrop = useCallback(
    async (dataTransfer: DataTransfer): Promise<void> => {
      const itemId = dataTransfer.getData(MEMRY_NOTE_DRAG_MIME)
      if (!itemId) return
      // Read before the first await: the drag data store is only readable
      // while the drop event is being dispatched.
      const draggedTab = readTabDragData(dataTransfer)

      const insertTarget = dropTarget
      onDragReset()

      if (!editable) return

      let referenceBlockId: string
      let placement: 'before' | 'after' = 'after'
      if (insertTarget) {
        referenceBlockId = insertTarget.blockId
        placement = insertTarget.position
      } else {
        referenceBlockId = editor.getTextCursorPosition().block.id
      }

      try {
        const file = await notesService.getFile(itemId)
        if (!file && draggedTab?.type === 'note') {
          // A markdown note is not a file to embed: link it, as `[[` would.
          editor.insertBlocks(
            [
              {
                type: 'paragraph',
                content: [createWikiLinkInlineContent(draggedTab.title, ''), ' ']
              }
            ],
            referenceBlockId,
            placement
          )
          return
        }
        if (!file?.absolutePath) {
          log.warn('Cannot embed dropped item: no file path', itemId)
          return
        }

        // Relative to the note, so the embed survives reaching another device
        // where the vault sits at a different absolute path. Falls back to the
        // absolute URL when the note's own path is unknown — the same trade
        // `saveAttachment` makes in the main process.
        const notePath = await fetchNotePath()
        const url =
          notePath && file.path
            ? noteRelativeRef(notePath, file.path)
            : toMemryFileUrl(file.absolutePath)
        const name = file.title || 'file'
        const mimeType = file.mimeType || ''

        if (file.fileType === 'image' || mimeType.startsWith('image/')) {
          editor.insertBlocks(
            [
              {
                type: 'image',
                props: { url, caption: name, previewWidth: DEFAULT_IMAGE_PREVIEW_WIDTH }
              }
            ],
            referenceBlockId,
            placement
          )
        } else {
          const [inserted] = editor.insertBlocks(
            [
              createFileBlockContent({
                url,
                name,
                size: file.fileSize ?? 0,
                mimeType,
                ...newFileDisplayProps(mimeType, pdfDisplay)
              })
            ],
            referenceBlockId,
            placement
          )
          if (mimeType === 'application/pdf') onPdfInserted?.(inserted.id)
        }
      } catch (error) {
        log.error('Failed to embed dropped item', itemId, error)
      }
    },
    [editable, editor, dropTarget, onDragReset, fetchNotePath, pdfDisplay, onPdfInserted]
  )

  // Capture-phase drop handler to intercept before BlockNote
  useEffect(() => {
    const container = containerRef.current
    if (!container) return undefined

    const captureDropHandler = (e: DragEvent): void => {
      const dataTransfer = e.dataTransfer
      if (!dataTransfer) return

      const files = Array.from(dataTransfer.files || [])
      const hasNonImageFiles = files.some((f) => !isImageFile(f))

      if (hasNonImageFiles) {
        e.preventDefault()
        e.stopPropagation()

        // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- the assertion bridges two unrelated structural types; the unknown hop is deliberate; boundary cast: the runtime shape is fixed by the producer named at this call, which has no exported type
        void handleNonImageDrop({
          // oxlint-disable-next-line typescript/no-misused-spread -- spread kept as is: it builds the synthetic event object handed to handleNonImageDrop, and replacing it would change that object
          ...e,
          dataTransfer,
          preventDefault: () => e.preventDefault(),
          stopPropagation: () => e.stopPropagation(),
          currentTarget: container
        } as unknown as React.DragEvent)
        return
      }

      // Dragged PDF highlight card from the Highlights inspector (Paper C5, E6).
      if (files.length === 0 && dataTransfer.types.includes(MEMRY_PDF_HIGHLIGHT_DRAG_MIME)) {
        const highlightPayload = readPdfHighlightDragData(dataTransfer)
        if (!highlightPayload) return
        e.preventDefault()
        e.stopPropagation()
        const insertTarget = dropTarget
        onDragReset()
        if (!editable) return
        if (highlightPayload.privacy === 'excluded') {
          toast.warning(
            getI18n().getFixedT(null, 'notes')('pdfAnnotations.privacy.excludedReuseBlocked')
          )
          return
        }
        if (highlightPayload.privacy === 'local_only' && !noteLocalOnly) {
          toast.warning(
            getI18n().getFixedT(null, 'notes')('pdfAnnotations.privacy.localDragBlocked')
          )
          return
        }
        const referenceBlockId = insertTarget
          ? insertTarget.blockId
          : editor.getTextCursorPosition().block.id
        const placement: 'before' | 'after' = insertTarget ? insertTarget.position : 'after'
        editor.insertBlocks(
          [createPdfHighlightBlockContent(highlightPayload, { includeComment: false })],
          referenceBlockId,
          placement
        )
        return
      }

      // Internal file-type sidebar item (no OS files on the drag).
      if (files.length === 0 && dataTransfer.types.includes(MEMRY_NOTE_DRAG_MIME)) {
        e.preventDefault()
        e.stopPropagation()
        void handleInternalItemDrop(dataTransfer)
      }
    }

    container.addEventListener('drop', captureDropHandler, { capture: true })

    return () => {
      container.removeEventListener('drop', captureDropHandler, { capture: true })
    }
  }, [
    handleNonImageDrop,
    handleInternalItemDrop,
    containerRef,
    dropTarget,
    onDragReset,
    editable,
    noteLocalOnly,
    editor
  ])

  return { uploadFile, handleNonImageDrop, handleInternalItemDrop, pasteClipboardFiles }
}
