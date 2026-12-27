/**
 * Memry's block side menu — the menu behind a block's drag handle.
 *
 * BlockNote's stock drag-handle menu carries two items (Delete, Colors). This
 * one adds the rest of the Notion-shaped set: Turn into, Duplicate, Move to and
 * Comment, plus Cancel item on a checklist item and Move to journal day. It is
 * built ON TOP of the default items rather than replacing them,
 * so `RemoveBlockItem` keeps its behaviour and its `data-test` hooks.
 *
 * Everything acts on the block whose handle was clicked, with three exceptions
 * when that block is part of a marquee block selection: Turn into converts
 * every text block in the selection (non-text blocks such as tables are
 * skipped), Colors colours every block in it, and Copy copies the whole
 * selection in document order. Duplicate,
 * Move to, Delete and Comment stay single-block, because the handle itself
 * names the target.
 *
 * @module note/content-area/block-side-menu
 */

/* oxlint-disable typescript/no-explicit-any -- BlockNote's own default
   drag-handle items type the editor as `<any, any, any>`; narrowing here would
   make Memry's heterogeneous block schema unassignable at every call site. */

import { useCallback, useMemo, type ComponentProps, type FC, type ReactNode } from 'react'
import {
  SideMenu,
  SideMenuController,
  useBlockNoteEditor,
  useComponentsContext,
  useExtensionState
} from '@blocknote/react'
import { SideMenuExtension } from '@blocknote/core/extensions'
import { TextSelection } from 'prosemirror-state'
import type { Node as ProseMirrorNode } from 'prosemirror-model'
import type { BlockNoteEditor } from '@blocknote/core'
import { toast } from 'sonner'
import {
  ArrowRight,
  Calendar,
  CheckSquare,
  Clipboard,
  Copy,
  LayoutTemplate,
  MessageCircle,
  Palette,
  RotateCcw,
  Trash2,
  Type,
  XCircle
} from '@/lib/icons'
import { useT } from '@memry/i18n/renderer'
import { isMac } from '@/lib/shortcut-catalog'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { updateBlocksBatch } from './block-batch-ops'
import { copyBlocksFromMenu } from './block-clipboard'
import { BlockColorsItem } from './block-colors-item'
import {
  GuardedRemoveBlockItem,
  HideInPortalItem,
  PortalToBlockItem
} from './portal-flows/portal-side-menu-items'
import { getEditorSelectionFromState, getProseMirrorState } from './review-formatting-toolbar'
import type { TemplateAnchor } from './insert-template'
import { getBlockSelection, getMarqueeSelectedBlocks } from './marquee-block-registry'
import { getCheckboxTaskActions } from './checkbox-task-actions'
import { cancelShortcutLabel, toggleChecklistCanceled } from './checklist-cancel'
import {
  restoreCollapsedHeadingSelectionAfterCancel,
  selectCollapsedHeadingSectionForDrag
} from './collapsed-heading-drag'
import { getLiveProseMirrorView } from './live-prosemirror-view'
import { isBlockMoving } from './moving-blocks'
import { useTaskBlockDragData } from './task-block/task-block-drag'
import type { ReviewSelection } from './types'
import { TURN_INTO_TARGETS } from './turn-into-targets'

type AnyBlock = { id: string; type: string; props?: Record<string, unknown>; content?: unknown }

const log = createLogger('BlockSideMenu')

/**
 * Blocks with no inline text of their own. Turn into and Comment are hidden on
 * these: converting a file block to a heading is meaningless, and CriticMarkup
 * wraps TEXT — there is nothing for a comment to anchor to.
 */
const NON_TEXT_BLOCK_TYPES = new Set([
  'file',
  'image',
  'video',
  'audio',
  'youtubeEmbed',
  'bookmark',
  'taskBlock',
  'table',
  // A formula's text is LaTeX source, which is edited in its own popup. Turn
  // Into would hand that source to a paragraph, and a comment has no run of
  // prose to anchor to.
  'mathBlock',
  // A drawing, whose only state is the canvas id it points at.
  'whiteboard'
])

/**
 * Blocks that own an attachment. "Move to" is hidden on these: the bytes live
 * under `attachments/<owning note id>/` and the target note's
 * `attachmentReferences` row never gains the id, so the embed would resolve on
 * this machine and be broken on every other device. Not a door to open by
 * accident — see the plan's Move to section.
 */
const ATTACHMENT_BLOCK_TYPES = new Set(['file', 'image', 'video', 'audio'])

function useCurrentBlock(): AnyBlock | undefined {
  const editor = useBlockNoteEditor<any, any, any>()
  return useExtensionState(SideMenuExtension, {
    editor,
    selector: (state) => state?.block
  }) as AnyBlock | undefined
}

/** Inline text carried by a block, used to decide if a comment can anchor. */
function blockText(block: AnyBlock): string {
  const content = block.content
  if (!Array.isArray(content)) return ''
  return content
    .map((node) => (typeof node === 'object' && node && 'text' in node ? String(node.text) : ''))
    .join('')
}

/** True when the block embeds a vault attachment, block-level or inline. */
function carriesAttachment(block: AnyBlock): boolean {
  if (ATTACHMENT_BLOCK_TYPES.has(block.type)) return true
  const content = block.content
  if (!Array.isArray(content)) return false
  return content.some(
    (node) =>
      typeof node === 'object' &&
      node !== null &&
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- inline content nodes are a union; every member exposes an optional string type
      (node as { type?: string }).type === 'inlineImage'
  )
}

/**
 * ProseMirror range covering a block's inline content.
 *
 * A block container node carries the block id; its first textblock descendant
 * holds the inline content the comment must wrap.
 */
function findBlockInlineRange(
  doc: ProseMirrorNode,
  blockId: string
): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null

  doc.descendants((node, pos) => {
    if (found) return false
    if ((node.attrs as { id?: string } | undefined)?.id !== blockId) return true

    node.descendants((child, childPos) => {
      if (found || !child.isTextblock) return !found
      const from = pos + 1 + childPos + 1
      found = { from, to: from + child.content.size }
      return false
    })
    return false
  })

  return found
}

function MenuItem({
  icon,
  label,
  shortcut,
  onClick
}: {
  icon: ReactNode
  label: string
  shortcut?: string
  onClick: () => void
}) {
  const Components = useComponentsContext()!
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" icon={icon} onClick={onClick}>
      {label}
      {shortcut ? (
        <span className="bn-menu-item-shortcut ms-auto ps-4 opacity-60">{shortcut}</span>
      ) : null}
    </Components.Generic.Menu.Item>
  )
}

/**
 * Blocks a Turn into from `block`'s handle converts: the whole marquee
 * selection when the block is in it, otherwise the block alone. Non-text
 * blocks drop out, so a table in the selection stays a table.
 */
function turnIntoTargets(editor: any, block: AnyBlock): AnyBlock[] {
  const selected = getMarqueeSelectedBlocks<AnyBlock>(editor)
  if (!selected?.some((each) => each.id === block.id)) return [block]
  return selected.filter((target) => !NON_TEXT_BLOCK_TYPES.has(target.type))
}

function TurnIntoItem() {
  const { t } = useT('notes')
  const Components = useComponentsContext()!
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()

  if (!block || NON_TEXT_BLOCK_TYPES.has(block.type)) return null

  // Only offer types this editor's schema actually carries — the note body and
  // the task/inbox editors do not share a schema.
  const targets = TURN_INTO_TARGETS.filter((target) =>
    Boolean(editor.schema.blockSchema[target.type])
  )
  if (targets.length === 0) return null

  return (
    <Components.Generic.Menu.Root position="right" sub={true}>
      <Components.Generic.Menu.Trigger sub={true}>
        <Components.Generic.Menu.Item
          className="bn-menu-item"
          icon={<Type size={16} />}
          subTrigger={true}
        >
          {t('editor.blockMenu.turnInto')}
        </Components.Generic.Menu.Item>
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown sub={true} className="bn-menu-dropdown">
        {targets.map((target) => (
          <Components.Generic.Menu.Item
            key={target.key}
            className="bn-menu-item"
            onClick={() => {
              const blocks = turnIntoTargets(editor, block)
              // `updateBlockTr` keeps `children`, so an indented sub-list survives
              // the conversion instead of being silently dropped. One
              // transaction, so one undo reverts the whole selection.
              updateBlocksBatch(
                editor,
                blocks.map((each) => each.id),
                { type: target.type, props: target.props ?? {} }
              )
              // Without the actions (a template, a review surface) the block is
              // left an ordinary checkbox, which the owning editor converts.
              if (target.key === 'task') {
                const actions = getCheckboxTaskActions(editor)
                for (const each of blocks) actions?.toTask(each.id)
              }
              // Converted blocks change height; the highlight rects would be stale.
              if (blocks.length > 1) getBlockSelection(editor)?.clear()
            }}
          >
            {t(`editor.blockMenu.turnIntoTypes.${target.key}`)}
          </Components.Generic.Menu.Item>
        ))}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  )
}

/**
 * A task block back to a plain checkbox holding its line. Only for a task with
 * no subtasks under it; the task itself is asked about by the editor's removal
 * prompt, as for any task that leaves the note.
 */
function TaskToCheckboxItem() {
  const { t } = useT('notes')
  const editor = useBlockNoteEditor<any, any, any>()
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the compiler needs it: removing it fails typecheck because BlockNote's generic block types differ from what lint infers
  const block = useCurrentBlock() as (AnyBlock & { children?: unknown[] }) | undefined
  const actions = getCheckboxTaskActions(editor)

  if (!block || !actions || block.type !== 'taskBlock' || block.children?.length) return null

  return (
    <MenuItem
      icon={<CheckSquare size={16} />}
      label={t('editor.blockMenu.turnIntoCheckbox')}
      onClick={() => actions.toCheckbox(block.id)}
    />
  )
}

/** Cancel a checklist item without deleting it, or restore a canceled one. */
function CancelChecklistItem() {
  const { t } = useT('notes')
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()

  if (block?.type !== 'checkListItem' || !editor.isEditable) return null
  const canceled = block.props?.canceled === true

  return (
    <MenuItem
      icon={canceled ? <RotateCcw size={16} /> : <XCircle size={16} />}
      label={t(canceled ? 'editor.blockMenu.restoreItem' : 'editor.blockMenu.cancelItem')}
      shortcut={cancelShortcutLabel()}
      onClick={() => toggleChecklistCanceled(editor, block.id)}
    />
  )
}

function CopyItem() {
  const { t } = useT('notes')
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()

  const copy = useCallback(() => {
    if (!block) return
    copyBlocksFromMenu(editor, block.id).catch((err: unknown) => {
      log.error('Failed to copy blocks', err)
      toast.error(extractErrorMessage(err, t('editor.blockMenu.copyFailed')))
    })
  }, [editor, block, t])

  if (!block) return null

  return (
    <MenuItem icon={<Clipboard size={16} />} label={t('editor.blockMenu.copy')} onClick={copy} />
  )
}

function DuplicateItem() {
  const { t } = useT('notes')
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()

  const duplicate = useCallback(() => {
    if (!block) return
    duplicateBlock(editor, block.id)
  }, [editor, block])

  if (!block) return null

  return (
    <MenuItem
      icon={<Copy size={16} />}
      label={t('editor.blockMenu.duplicate')}
      shortcut={duplicateShortcutLabel()}
      onClick={duplicate}
    />
  )
}

function MoveToItem({ onRequestMove }: { onRequestMove?: (blockId: string) => void }) {
  const { t } = useT('notes')
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()

  // A block already on its way out stays until its move settles.
  if (!block || !onRequestMove || isBlockMoving(editor, block.id)) return null
  // Moving an attachment-bearing block would break the embed on every other
  // device; the item is hidden rather than shown failing.
  if (carriesAttachment(block)) return null

  return (
    <MenuItem
      icon={<ArrowRight size={16} />}
      label={t('editor.blockMenu.moveTo')}
      onClick={() => onRequestMove(block.id)}
    />
  )
}

function MoveToJournalItem({
  onRequestMoveToJournal
}: {
  onRequestMoveToJournal?: (blockId: string) => void
}) {
  const { t } = useT('notes')
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()

  // Hidden on attachment blocks and on a block mid-move, as "Move to" is.
  if (!block || !onRequestMoveToJournal || carriesAttachment(block)) return null
  if (isBlockMoving(editor, block.id)) return null

  return (
    <MenuItem
      icon={<Calendar size={16} />}
      label={t('editor.blockMenu.moveToJournalDay')}
      onClick={() => onRequestMoveToJournal(block.id)}
    />
  )
}

function InsertTemplateItem({
  onRequestInsertTemplate
}: {
  onRequestInsertTemplate?: (anchor: TemplateAnchor) => void
}) {
  const { t } = useT('notes')
  const block = useCurrentBlock()

  if (!block || !onRequestInsertTemplate) return null

  return (
    <MenuItem
      icon={<LayoutTemplate size={16} />}
      label={t('editor.blockMenu.insertTemplate')}
      onClick={() => onRequestInsertTemplate({ blockId: block.id, placement: 'after' })}
    />
  )
}

function CommentItem({ onAddComment }: { onAddComment?: (selection: ReviewSelection) => void }) {
  const { t } = useT('notes')
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()

  const addComment = useCallback(() => {
    if (!block || !onAddComment) return
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- the assertion bridges two unrelated structural types; the unknown hop is deliberate; BlockNote types blocks against its custom schema generics; this helper takes the structural shape and the editor is any-typed at this seam
    const typed = editor as unknown as BlockNoteEditor
    const state = getProseMirrorState(typed)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the any-typed editor exposes prosemirrorView at runtime
    const view = (editor as { prosemirrorView?: { dispatch: (tr: unknown) => void } })
      .prosemirrorView
    const range = findBlockInlineRange(state.doc, block.id)
    if (!range || range.to <= range.from || !view) return

    // The review composer anchors to a ProseMirror range, so select the block's
    // text first and then read the selection back through the same helper the
    // formatting toolbar's comment button uses.
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, range.from, range.to)))
    onAddComment(getEditorSelectionFromState(typed, getProseMirrorState(typed)))
  }, [editor, block, onAddComment])

  if (!block || !onAddComment) return null
  if (NON_TEXT_BLOCK_TYPES.has(block.type)) return null
  if (!blockText(block).trim()) return null

  return (
    <MenuItem
      icon={<MessageCircle size={16} />}
      label={t('editor.blockMenu.comment')}
      onClick={addComment}
    />
  )
}

/**
 * Duplicate a block and its subtree, inserting the copy directly below.
 *
 * Exported so the ⌘D editor plugin and the menu item share one implementation.
 */
export function duplicateBlock(editor: any, blockId: string): boolean {
  const block = editor.getBlock(blockId)
  if (!block) return false
  // `id` is stripped from the copy (and from every descendant) so BlockNote
  // mints fresh ones; reusing them would collide with the original.
  const stripIds = (node: any): any => ({
    ...node,
    id: undefined,
    children: Array.isArray(node.children) ? node.children.map(stripIds) : node.children
  })
  editor.insertBlocks([stripIds(block)], block, 'after')
  return true
}

export function duplicateShortcutLabel(): string {
  return isMac ? '⌘D' : 'Ctrl+D'
}

export interface BlockSideMenuProps {
  /** Opens the review comment composer; omitted where review is not wired. */
  onAddComment?: (selection: ReviewSelection) => void
  /** Opens the "move block to another note" picker for the given block. */
  onRequestMove?: (blockId: string) => void
  /** Opens the "move block to a journal day" calendar for the given block. */
  onRequestMoveToJournal?: (blockId: string) => void
  onRequestInsertTemplate?: (anchor: TemplateAnchor) => void
}

interface BlockSideMenuControllerProps extends BlockSideMenuProps {
  /** Passed straight to BlockNote so the caller can reposition the menu. */
  floatingUIOptions?: ComponentProps<typeof SideMenuController>['floatingUIOptions']
}

/**
 * Mount inside `<BlockNoteView>` to replace the stock side menu.
 *
 * `SideMenuController` renders its `sideMenu` component with no props, so the
 * handlers are closed over here rather than threaded through BlockNote.
 */
export function BlockSideMenuController({
  onAddComment,
  onRequestMove,
  onRequestMoveToJournal,
  onRequestInsertTemplate,
  floatingUIOptions
}: BlockSideMenuControllerProps) {
  const { t } = useT('notes')
  useTaskBlockDragData()

  const dragHandleMenu = useMemo<FC>(
    () => () => (
      <MemryDragHandleMenu
        onAddComment={onAddComment}
        onRequestMove={onRequestMove}
        onRequestMoveToJournal={onRequestMoveToJournal}
        onRequestInsertTemplate={onRequestInsertTemplate}
      />
    ),
    [onAddComment, onRequestMove, onRequestMoveToJournal, onRequestInsertTemplate]
  )

  const sideMenu = useMemo<FC>(
    () => () => <MemrySideMenu dragHandleMenu={dragHandleMenu} />,
    [dragHandleMenu]
  )

  // BlockNote mounts the side menu at its container's origin, over the start
  // of the first line, and hands floating-ui the hovered block only in a later
  // effect. A press landing in between hit the invisible plus button and
  // inserted an empty block under the line (#3967). The transition's initial
  // phase ends in the next animation frame, whose render first runs that effect
  // and places the menu, so the menu ignores the pointer until it is placed.
  const placedFloatingUIOptions = useMemo(
    () => ({
      ...floatingUIOptions,
      useTransitionStylesProps: {
        initial: { opacity: 0, pointerEvents: 'none' as const },
        ...floatingUIOptions?.useTransitionStylesProps
      }
    }),
    [floatingUIOptions]
  )

  // `t` is read here only so the menu re-renders on a language change; the
  // labels themselves are resolved inside each item.
  void t

  return <SideMenuController sideMenu={sideMenu} floatingUIOptions={placedFloatingUIOptions} />
}

/**
 * BlockNote 0.54 no longer tags `.bn-side-menu` with the hovered block's type,
 * so the wrapper carries it for `base.css` to size the menu per block type.
 */
function MemrySideMenu({ dragHandleMenu }: { dragHandleMenu: FC }) {
  const editor = useBlockNoteEditor<any, any, any>()
  const block = useCurrentBlock()
  return (
    <div
      data-side-menu-block-type={block?.type}
      onDragStartCapture={() => {
        if (block?.id) {
          selectCollapsedHeadingSectionForDrag(getLiveProseMirrorView(editor), block.id)
        }
      }}
      onDragEndCapture={() => {
        restoreCollapsedHeadingSelectionAfterCancel(getLiveProseMirrorView(editor), block?.id)
      }}
    >
      <SideMenu dragHandleMenu={dragHandleMenu} />
    </div>
  )
}

function MemryDragHandleMenu({
  onAddComment,
  onRequestMove,
  onRequestMoveToJournal,
  onRequestInsertTemplate
}: BlockSideMenuProps) {
  const { t } = useT('notes')
  const Components = useComponentsContext()!

  return (
    <Components.Generic.Menu.Dropdown className="bn-menu-dropdown bn-drag-handle-menu">
      <TurnIntoItem />
      <TaskToCheckboxItem />
      <CancelChecklistItem />
      <BlockColorsItem>
        <span className="flex items-center gap-2">
          <Palette size={16} aria-hidden />
          {t('editor.blockMenu.colors')}
        </span>
      </BlockColorsItem>
      <Components.Generic.Menu.Divider />
      <CopyItem />
      <DuplicateItem />
      <InsertTemplateItem onRequestInsertTemplate={onRequestInsertTemplate} />
      <MoveToItem onRequestMove={onRequestMove} />
      <MoveToJournalItem onRequestMoveToJournal={onRequestMoveToJournal} />
      <PortalToBlockItem />
      <HideInPortalItem />
      <GuardedRemoveBlockItem>
        <span className="flex items-center gap-2">
          <Trash2 size={16} aria-hidden />
          {t('editor.blockMenu.delete')}
        </span>
      </GuardedRemoveBlockItem>
      <Components.Generic.Menu.Divider />
      <CommentItem onAddComment={onAddComment} />
    </Components.Generic.Menu.Dropdown>
  )
}
