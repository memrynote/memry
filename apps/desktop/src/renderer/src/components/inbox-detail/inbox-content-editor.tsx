/**
 * InboxContentEditor Component
 * BlockNote-based editor for editing inbox item content
 * Simpler than the full note ContentArea - no wiki links or file attachments
 */

import { memo, useCallback, useEffect, useRef } from 'react'
import { FormattingToolbarController, useCreateBlockNote } from '@blocknote/react'
import { useEditorTeardown } from '@/hooks/use-editor-teardown'
import { BlockNoteView } from '@blocknote/shadcn'
import { LinkAddressToolbarController } from '@/components/note/content-area/link-address-toolbar'
import {
  EDITOR_LINKS,
  EditorFormattingToolbar,
  useEditorLinkClicks
} from '@/components/note/content-area/editor-links'
import {
  StockSlashMenuController,
  withShortcutLabels
} from '@/components/note/content-area/editor-shortcut-labels'
import { en as coreEn } from '@blocknote/core/locales'
import { useTheme } from 'next-themes'

// BlockNote styles

import '@blocknote/shadcn/style.css'

import { cn } from '@/lib/utils'
import { createLogger } from '@/lib/logger'
import { extractTitleFromBlocks } from '@/lib/blocknote-title'
import { blockNoteShadCNComponents } from '@/lib/blocknote-shadcn-components'
import { useT } from '@memry/i18n/renderer'

const log = createLogger('Component:InboxContentEditor')

interface InboxContentEditorProps {
  /** Initial content (markdown) */
  initialContent: string | null
  /** Called when content changes */
  onContentChange?: (content: string) => void
  /** Called when the first line (title) changes */
  onTitleChange?: (title: string) => void
  /** Whether the editor is editable */
  editable?: boolean
  /** Optional placeholder text */
  placeholder?: string
  /** Optional className */
  className?: string
}

/**
 * InboxContentEditor - BlockNote-based rich text editor for inbox items
 *
 * Features:
 * - Block-based editing
 * - Slash commands for inserting blocks
 * - Formatting toolbar on text selection
 * - Auto-saves on content change
 */
export const InboxContentEditor = memo(function InboxContentEditor({
  initialContent,
  onContentChange,
  onTitleChange,
  editable = true,
  placeholder = 'Edit your captured text...',
  className
}: InboxContentEditorProps) {
  const { t: tPhaseF } = useT('inbox')
  const { t: tNotes } = useT('notes')
  // Get current theme for dark mode support
  const { resolvedTheme } = useTheme()
  const editorTheme = resolvedTheme === 'dark' ? 'dark' : 'light'

  // Track if initial content has been loaded
  const initialContentLoadedRef = useRef(false)

  // Track if content is ready for saving
  const isContentReadyRef = useRef(false)

  // Create the BlockNote editor
  const editor = useCreateBlockNote({
    // Same header-row toggle the note body gets — the same markdown round-trip
    // applies here, so the two surfaces have to agree about tables.
    tables: { headers: true },
    links: EDITOR_LINKS,
    placeholders: {
      default: placeholder,
      heading: tNotes('editor.content.headingPlaceholder'),
      bulletListItem: tNotes('editor.content.listPlaceholder'),
      numberedListItem: tNotes('editor.content.listPlaceholder'),
      checkListItem: tNotes('editor.content.todoPlaceholder')
    },
    dictionary: withShortcutLabels(coreEn)
  })

  // `useCreateBlockNote` never disposes what it builds.
  useEditorTeardown(editor)

  const containerRef = useRef<HTMLElement>(null)
  useEditorLinkClicks(containerRef)

  // Parse and load initial content
  useEffect(() => {
    if (initialContentLoadedRef.current) {
      return
    }
    initialContentLoadedRef.current = true

    async function loadContent() {
      if (typeof initialContent !== 'string' || !initialContent.trim()) {
        isContentReadyRef.current = true
        return
      }
      try {
        // Inbox content is markdown (article extraction, captured text, screenshots).
        // Parse it like the note page so bold/headings/links render instead of raw `**…**`.
        // BlockNote's parse/serialize helpers resolve asynchronously at runtime
        // even though their types are synchronous, so await a wrapped Promise.
        const blocks = await Promise.resolve(editor.tryParseMarkdownToBlocks(initialContent))
        if (blocks.length > 0) {
          editor.replaceBlocks(editor.document, blocks)
        }
      } catch (error) {
        log.error('Failed to parse markdown content', error)
      } finally {
        isContentReadyRef.current = true
      }
    }
    void loadContent()
  }, [editor, initialContent])

  // Handle content changes - convert to HTML and notify parent
  const handleChange = useCallback(async () => {
    if (!isContentReadyRef.current) return

    try {
      onTitleChange?.(extractTitleFromBlocks(editor.document))

      if (onContentChange) {
        const markdown = await Promise.resolve(editor.blocksToMarkdownLossy(editor.document))
        onContentChange(markdown)
      }
    } catch (error) {
      log.error('Failed to convert content', error)
    }
  }, [editor, onContentChange, onTitleChange])

  const handleContainerMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!editable) return

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- mousedown on a div is dispatched on an element, never a bare Node
      const target = e.target as HTMLElement

      if (
        target.closest('[contenteditable="true"]')?.contains(target) &&
        target.closest('.bn-block-content')
      ) {
        return
      }

      if (target.closest('button, a, input')) {
        return
      }

      const editorElement = e.currentTarget.querySelector<HTMLElement>(
        '.bn-editor [contenteditable="true"]'
      )

      if (editorElement) {
        e.preventDefault()
        editorElement.focus()
      }
    },
    [editable]
  )

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- mousedown on the editor wrapper only forwards clicks in empty space to the editor
    <section
      ref={containerRef}
      className={cn(
        'inbox-content-editor prose prose-sm dark:prose-invert max-w-none',
        'min-h-[300px] flex flex-col',
        '[&_.bn-editor]:min-h-[280px] [&_.bn-editor]:flex-1',
        '[&_.bn-container]:flex-1',
        editable && 'cursor-text',
        className
      )}
      aria-label={tPhaseF('phaseF.componentsInboxDetailInboxContentEditor.contentEditor')}
      onMouseDown={handleContainerMouseDown}
    >
      <BlockNoteView
        editor={editor}
        editable={editable}
        onChange={() => void handleChange()}
        theme={editorTheme}
        shadCNComponents={blockNoteShadCNComponents}
        linkToolbar={false}
        formattingToolbar={false}
        slashMenu={false}
      >
        <LinkAddressToolbarController />
        <FormattingToolbarController formattingToolbar={EditorFormattingToolbar} />
        <StockSlashMenuController />
      </BlockNoteView>
    </section>
  )
})

export default InboxContentEditor
