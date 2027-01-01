/* oxlint-disable typescript/no-explicit-any */

import { useEffect, useState } from 'react'
import { AIExtension } from '@blocknote/xl-ai'
import { usePortalAncestry } from '../portal/portal-context'
import { rearmEditorUndoManager } from '../register-editor-plugin'
import type { HighlightInfo } from '../types'
import { scrollToAnchor } from '../scroll-to-anchor'
import { openClickedLink } from '../editor-links'
import { openLink } from '@/lib/external-link-guard'
import { TauriChatTransport } from '@/lib/ai/tauri-chat-transport'
import { useEditorTarget } from '@/commands'
import { createLogger } from '@/lib/logger'
import { scrollBehavior } from '@/lib/scroll-behavior'

const _log = createLogger('Hook:BlockNoteSetup')

interface BlockNoteSetupParams {
  editor: any
  /** Inline AI is on: the AI extension is registered. */
  aiEnabled?: boolean
  spellCheck?: boolean
  focusAtEndRef?: React.RefObject<((clickY?: number) => void) | null>
  editorContainerRef: React.RefObject<HTMLDivElement | null>
  onLinkClick?: (href: string) => void
  initialHighlight?: HighlightInfo
  /** For 'note_date' reminders: scroll to the inline date pill with this anchor id. */
  initialAnchorId?: string
}

interface BlockNoteSetupResult {
  aiReady: boolean
}

export function useBlockNoteSetup({
  editor,
  aiEnabled = false,
  spellCheck,
  focusAtEndRef,
  editorContainerRef,
  onLinkClick,
  initialHighlight,
  initialAnchorId
}: BlockNoteSetupParams): BlockNoteSetupResult {
  const [aiReady, setAiReady] = useState(false)
  const portal = usePortalAncestry().frames.some((frame) => frame.kind === 'window')

  // AI extension registration
  useEffect(() => {
    if (!aiEnabled) return undefined

    if (!editor.getExtension('ai')) {
      const aiExtension = AIExtension({ transport: new TauriChatTransport() })
      editor.registerExtension(aiExtension)
      rearmEditorUndoManager(editor._tiptapEditor)
    }

    const readyTimer = window.setTimeout(() => {
      setAiReady(Boolean(editor.getExtension('ai')))
    }, 0)

    const handleKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === 'j') {
        e.preventDefault()
        const ai = editor.getExtension('ai')
        if (!ai?.openAIMenuAtBlock) return
        const cursor = editor.getTextCursorPosition()
        if (cursor?.block?.id) {
          ai.openAIMenuAtBlock(cursor.block.id)
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)

    return () => {
      window.clearTimeout(readyTimer)
      document.removeEventListener('keydown', handleKeyDown)
      editor.unregisterExtension('ai')
      rearmEditorUndoManager(editor._tiptapEditor)
      // The editor can outlive this cleanup: a vault workspace kept mounted
      // while hidden runs it on hide and the setup again on reveal. Drop the
      // flag with the extension, so the reveal's setup flips it back and
      // renders the AI menu again.
      setAiReady(false)
    }
  }, [aiEnabled, editor])

  // Offer the editable editor to the Edit, Insert and Format commands of the
  // tab it renders in. A portal may still take commands with focus, but it edits
  // the source note and must never replace the host as the tab's default.
  useEditorTarget(editor.isEditable ? editor : null, { focusOnly: portal })

  // SpellCheck DOM sync
  useEffect(() => {
    if (spellCheck === undefined) return undefined
    const container = editorContainerRef.current
    if (!container) return undefined
    const applySpellCheck = (): void => {
      const ce = container.querySelector<HTMLElement>('[contenteditable="true"]')
      if (ce) ce.spellcheck = spellCheck
    }
    applySpellCheck()
    const t = setTimeout(applySpellCheck, 100)
    return () => clearTimeout(t)
  }, [spellCheck, editorContainerRef])

  // focusAtEndRef assignment
  useEffect(() => {
    if (!focusAtEndRef) return
    focusAtEndRef.current = (clickY) => {
      editor.focus()
      const blocks = editor.document
      if (blocks.length === 0) return

      const lastBlock = blocks[blocks.length - 1]
      // Only a click BELOW the last block is "start writing here". The same
      // mousedown handler also fires in the gutter beside the column, which is
      // where every block marquee starts, and inserting there appended a blank
      // paragraph to the note on each marquee drag. Beside the text, keep the
      // caret at the end of what is already written.
      if (clickY !== undefined) {
        const root: HTMLElement | undefined = editor.domElement
        const lastEl = Array.from(root?.querySelectorAll<HTMLElement>('[data-id]') ?? []).find(
          (el) => el.getAttribute('data-id') === lastBlock.id
        )
        if (lastEl && clickY <= lastEl.getBoundingClientRect().bottom) {
          editor.setTextCursorPosition(lastBlock.id, 'end')
          return
        }
      }

      // A click in the empty space below the note means "start writing here",
      // and until BlockNote 0.51 that worked by accident: every document
      // carried a real trailing empty paragraph, so the last block WAS an
      // empty paragraph and the caret landed in it. 0.51 made the trailing
      // block a widget decoration instead, so the last block is now the last
      // thing the user wrote — and typing appended to the end of it, turning
      // a new line into the same line.
      //
      // Insert the paragraph BlockNote's own trailing widget would have
      // inserted for a click on itself. Skipped when the document already
      // ends in an empty paragraph, so repeated clicks do not stack blank
      // blocks up.
      const content = lastBlock.content
      const isEmptyParagraph =
        lastBlock.type === 'paragraph' && Array.isArray(content) && content.length === 0
      if (isEmptyParagraph) {
        editor.setTextCursorPosition(lastBlock.id, 'end')
        return
      }

      const [inserted] = editor.insertBlocks([{ type: 'paragraph' }], lastBlock, 'after')
      editor.setTextCursorPosition(inserted, 'start')
    }
  }, [editor, focusAtEndRef])

  // External link click handler.
  //
  // Wiki-link chips are NOT handled here any more. A chip reads as its raw
  // `[[…]]` while the caret is beside it, and the chip element is hidden to
  // make room for that — which happens within milliseconds of mousedown, so by
  // the time `click` fires the chip is gone from the DOM and the event has been
  // retargeted to the paragraph. Navigation moved to
  // `createWikiLinkEditPlugin`, which claims the press at MOUSEDOWN so the
  // caret is never parked beside the chip and that paint never appears. Do not
  // restore a branch here: with both in place a click opens the note twice.
  // The editor's one link opener (editor-links.tsx); without `onLinkClick` it opens in the OS.
  useEffect(() => {
    const handleClick = (e: globalThis.MouseEvent): void =>
      openClickedLink(e, onLinkClick ?? openLink)

    // Scope the lookup to this instance's own container. `document.querySelector`
    // returns whichever `.bn-editor` is first in the document, so with more than
    // one editor mounted (split view, or a note alongside the inbox/task
    // description editors) every instance bound to the same element: clicks in
    // the first pane fired every pane's callbacks, and clicks in any later pane
    // fired none.
    const editorElement = editorContainerRef.current?.querySelector<HTMLElement>('.bn-editor')
    editorElement?.addEventListener('click', handleClick)

    return () => {
      editorElement?.removeEventListener('click', handleClick)
    }
  }, [onLinkClick, editorContainerRef])

  // Scroll to highlight on mount
  useEffect(() => {
    if (!initialHighlight?.text || !editorContainerRef.current) return undefined

    const scrollToHighlight = (): void => {
      const container = editorContainerRef.current
      if (!container) return

      const searchText = initialHighlight.text
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null)
      let node: Text | null

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the TreeWalker is created with SHOW_TEXT
      while ((node = walker.nextNode() as Text | null)) {
        const nodeText = node.textContent || ''
        const index = nodeText.toLowerCase().indexOf(searchText.toLowerCase())

        if (index !== -1) {
          const parentElement = node.parentElement
          if (parentElement) {
            parentElement.scrollIntoView({ behavior: scrollBehavior(), block: 'center' })

            const originalBg = parentElement.style.backgroundColor
            parentElement.style.backgroundColor = 'rgba(251, 191, 36, 0.4)'
            parentElement.style.transition = 'background-color 0.3s ease'

            setTimeout(() => {
              parentElement.style.backgroundColor = originalBg
            }, 3000)
          }
          break
        }
      }
    }

    const timeoutId = setTimeout(scrollToHighlight, 500)
    return () => clearTimeout(timeoutId)
  }, [initialHighlight, editorContainerRef])

  // Scroll to inline date pill on mount (from note_date reminder navigation).
  // The pill DOM only exists once the CRDT doc has loaded and rendered, which
  // can take longer than a single fixed delay on large/slow notes — so retry
  // until the anchor is found (or give up after ~2s) instead of a lone 500ms
  // shot that silently misses.
  useEffect(() => {
    if (!initialAnchorId || !editorContainerRef.current) return undefined

    let attempts = 0
    let timeoutId: ReturnType<typeof setTimeout>
    const tryScroll = (): void => {
      const container = editorContainerRef.current
      if (container && scrollToAnchor(container, initialAnchorId)) return
      if (++attempts >= 20) return
      timeoutId = setTimeout(tryScroll, 100)
    }
    timeoutId = setTimeout(tryScroll, 100)
    return () => clearTimeout(timeoutId)
  }, [initialAnchorId, editorContainerRef])

  // Derive aiReady so we don't reset state in an effect on prop change. The
  // registration is checked too: the AI components throw without the extension,
  // and a hidden workspace can render between the cleanup that unregisters it
  // and the state update that follows.
  return { aiReady: aiEnabled ? aiReady && Boolean(editor.getExtension('ai')) : false }
}
