import { createExtension, type ExtensionFactoryInstance } from '@blocknote/core'
import { SuggestionMenu } from '@blocknote/core/extensions'
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { CriticMarkupMark } from '@memry/shared'
import type * as Y from 'yjs'
import { isMac } from '@/lib/shortcut-catalog'
import { typingHoldOf } from '@/sync/typing-hold'
import type { WritingToolsSession } from '../writing-tools'
import { createAutoCloseBracketsPlugin } from './auto-close-brackets-plugin'
import { duplicateBlock } from './block-side-menu'
import { createBulletCollapsePlugin, type BulletCollapseLabels } from './bullet-collapse-plugin'
import { createChecklistCancelPlugin } from './checklist-cancel'
import { createCollapsedHeadingShiftPlugin } from './collapsed-heading-drag'
import { createCriticMarkupDecorationPlugin } from './critic-markup-decorations'
import { createDateMentionGhostPlugin } from './date-mention-ghost-plugin'
import type { DateMentionValue } from './date-mention-popover'
import { createFootnotePlugin, type FootnoteHover } from './footnote-decorations'
import { createHashTagInlinePlugin } from './hash-tag-inline-plugin'
import { createInlineCheckboxPlugin } from './inline-checkbox-plugin'
import { createMultiBlockIndentPlugin } from './multi-block-indent-plugin'
import { createPortalUsageChipPlugin } from './portal-flows/portal-usage-chip-plugin'
import { createNotePlugins } from './register-note-plugins'
import { createTypingHoldPlugin } from './typing-hold-plugin'
import { createWikiLinkBrokenPlugin } from './wiki-link-broken-plugin'
import { createWikiLinkEditPlugin } from './wiki-link-edit-plugin'
import { createWindowFocusPlugin } from './window-focus-plugin'
import type { TaskIndentOptions } from './hooks/task-block-marquee-indent'
import type { WikiLinkOpenTarget } from './types'

/**
 * Higher than every built-in TipTap/BlockNote extension (BlockNote's highest is
 * `uniqueID` at 10_000, TipTap default is 100), so prepended keymap/focus plugins
 * land at the front of `EditorState.plugins` identically to `(p, ps) => [p, ...ps]`.
 */
const PREPEND_EXTENSION_PRIORITY = 100_000

/**
 * Lower than every built-in TipTap/BlockNote extension (BlockNote's lowest is
 * 10, `xl-multi-column` is 40, TipTap default is 100), so appended plugins land
 * at the back of `EditorState.plugins` — notably keeping `bulletCollapse.handleDrop`
 * after `MultiColumnDropHandlerExtension` and `typingHold.view` after `ySync`/`yUndo`.
 */
const APPEND_EXTENSION_PRIORITY = 1

export const DUPLICATE_BLOCK_PLUGIN_KEY = new PluginKey('duplicateBlock')

export interface NoteEditorExtensionOptions {
  noteId?: string
  yjsDoc?: Y.Doc
  yjsFragment?: Y.XmlFragment
  isReviewEnabled: boolean
  writingTools?: WritingToolsSession | null
  getTaskIndentOptions: () => TaskIndentOptions
  onInternalLinkClick: (target: string, open?: WikiLinkOpenTarget) => void
  onAcceptDatePill: (from: number, to: number, value: DateMentionValue) => void
  getReviewMarks: () => CriticMarkupMark[]
  getReviewPlainMarkdown: () => string
  getReviewEditorOffset: (sourceOffset: number) => number | null
  onFootnoteHover: (hover: FootnoteHover | null) => void
  getTagColor: (tag: string) => string
  bulletCollapseLabels: BulletCollapseLabels
  checklistCancelLabels: { readonly canceled: string }
}

function createDuplicateBlockPlugin(editor: {
  getTextCursorPosition?: () => { block?: { id?: string } } | undefined
}): Plugin {
  return new Plugin({
    key: DUPLICATE_BLOCK_PLUGIN_KEY,
    props: {
      handleKeyDown: (_view, event) => {
        const mod = isMac ? event.metaKey : event.ctrlKey
        if (!mod || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'd') {
          return false
        }
        const blockId = editor.getTextCursorPosition?.()?.block?.id
        if (!blockId) return false
        event.preventDefault()
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `duplicateBlock` takes the BlockNote editor passed by `createExtension`
        return duplicateBlock(editor as Parameters<typeof duplicateBlock>[0], blockId)
      }
    }
  })
}

/**
 * Registers all static MemryNote note-editor ProseMirror plugins ONCE at
 * `BlockNoteEditor` construction instead of in 18 post-mount `useEffect`s.
 *
 * Every post-mount `registerPlugin` runs `EditorState.reconfigure`, which tears
 * down and recreates `ySyncPlugin`'s view and forces a full-document
 * `ProsemirrorBinding._forceRerender()` plus `Y.UndoManager` re-arming. Moving
 * static plugins into editor construction drops mount reconfigures to zero and
 * keeps the exact plugin ordering (prepended keymaps ahead of BlockNote,
 * appended drop/decoration plugins behind it).
 */
export function createNoteEditorExtensions(
  options: NoteEditorExtensionOptions
): ExtensionFactoryInstance {
  return createExtension(({ editor }) => {
    const prependPlugins: Plugin[] = [
      createDuplicateBlockPlugin(editor),
      createCollapsedHeadingShiftPlugin(),
      createAutoCloseBracketsPlugin(),
      createWikiLinkEditPlugin({
        openMenu: () =>
          editor.getExtension(SuggestionMenu)?.openSuggestionMenu('[[', {
            deleteTriggerCharacter: false
          }),
        onNavigate: (target, open) => {
          window.dispatchEvent(new CustomEvent('wikilink:click', { detail: { target } }))
          options.onInternalLinkClick(target, open)
        }
      }),
      createDateMentionGhostPlugin({
        onAcceptPill: (from, to, value) => options.onAcceptDatePill(from, to, value)
      }),
      createWindowFocusPlugin(),
      createMultiBlockIndentPlugin(editor, options.getTaskIndentOptions)
    ]

    const appendPlugins: Plugin[] = [
      ...(options.noteId
        ? [
            createPortalUsageChipPlugin({
              label: (count) => String(count),
              onOpen: () => {}
            })
          ]
        : []),
      ...(options.isReviewEnabled
        ? [
            createCriticMarkupDecorationPlugin(
              options.getReviewMarks,
              options.getReviewPlainMarkdown,
              options.getReviewEditorOffset,
              options.yjsFragment
            )
          ]
        : []),
      createWikiLinkBrokenPlugin(),
      ...createNotePlugins(),
      ...(options.yjsDoc ? [createTypingHoldPlugin(typingHoldOf(options.yjsDoc))] : []),
      createFootnotePlugin(options.onFootnoteHover),
      createHashTagInlinePlugin(options.getTagColor),
      createBulletCollapsePlugin(options.bulletCollapseLabels),
      createInlineCheckboxPlugin(),
      createChecklistCancelPlugin(editor, options.checklistCancelLabels),
      ...(options.writingTools && options.yjsDoc
        ? [options.writingTools.createPlugin(options.yjsDoc)]
        : [])
    ]

    return {
      key: 'memryNotePlugins',
      tiptapExtensions: [
        Extension.create({
          name: 'memryNotePrependPlugins',
          priority: PREPEND_EXTENSION_PRIORITY,
          addProseMirrorPlugins: () => prependPlugins
        }),
        Extension.create({
          name: 'memryNoteAppendPlugins',
          priority: APPEND_EXTENSION_PRIORITY,
          addProseMirrorPlugins: () => appendPlugins
        })
      ]
    }
  })()
}
