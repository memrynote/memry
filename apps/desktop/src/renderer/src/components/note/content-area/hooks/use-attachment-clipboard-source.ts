/* oxlint-disable typescript/no-explicit-any -- ContentArea holds its BlockNote editor untyped */

import { useEffect, useRef } from 'react'
import type { PastedAttachmentSource } from '../../../../../../generated/bindings'
import { createLogger } from '@/lib/logger'
import { vaultService } from '@/services/vault-service'
import { registerAttachmentSource, writeAttachmentSource } from '../paste-attachments'

const log = createLogger('Hook:AttachmentClipboardSource')

interface AttachmentClipboardSourceParams {
  editor: any
  containerRef: React.RefObject<HTMLDivElement | null>
  noteId?: string
  /** The note's path when the page passes it; otherwise `fetchNotePath` finds it. */
  notePath?: string
  fetchNotePath: () => Promise<string | undefined>
}

/**
 * Names the note and vault this editor's blocks are copied from, so a paste
 * into another note or vault can bring their attachments along
 * (`paste-attachments.ts`).
 *
 * The copy event is synchronous and the paths come from the host, so they are
 * looked up when the note opens and read when a copy happens.
 */
export function useAttachmentClipboardSource({
  editor,
  containerRef,
  noteId,
  notePath,
  fetchNotePath
}: AttachmentClipboardSourceParams): void {
  const sourceRef = useRef<PastedAttachmentSource | null>(null)

  useEffect(() => {
    sourceRef.current = null
    if (!noteId) return undefined
    let cancelled = false
    Promise.all([notePath ?? fetchNotePath(), vaultService.getStatus()])
      .then(([path, status]) => {
        if (cancelled || !path || !status.path) return
        sourceRef.current = { vaultPath: status.path, notePath: path, noteId }
      })
      .catch((error: unknown) => {
        log.warn('Copied blocks will not carry their attachments: note path lookup failed', {
          noteId,
          error
        })
      })
    return () => {
      cancelled = true
    }
  }, [noteId, notePath, fetchNotePath])

  useEffect(() => {
    if (!editor) return undefined
    return registerAttachmentSource(editor, () => sourceRef.current)
  }, [editor])

  // BlockNote's own copy and cut write `blocknote/html` in the editor's DOM
  // handler; this adds the source as the event bubbles out of the editor.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    const onClipboard = (event: ClipboardEvent): void => {
      if (!event.clipboardData?.types.includes('blocknote/html')) return
      writeAttachmentSource(event.clipboardData, sourceRef.current)
    }
    container.addEventListener('copy', onClipboard)
    container.addEventListener('cut', onClipboard)
    return () => {
      container.removeEventListener('copy', onClipboard)
      container.removeEventListener('cut', onClipboard)
    }
  }, [containerRef])
}
