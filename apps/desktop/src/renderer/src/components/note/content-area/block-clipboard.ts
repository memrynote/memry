/**
 * Copy blocks to the clipboard from the block menu.
 *
 * Three flavours go on the clipboard, the same set BlockNote's own Cmd+C
 * writes:
 * - `blocknote/html`: ProseMirror's clipboard serialization of the block
 *   nodes. Pasting back into a Memry editor reads this first, so the blocks
 *   come back as they were: colours, toggles, callouts, task blocks.
 * - `text/html`: BlockNote's external HTML, for rich paste into other apps.
 * - `text/plain`: the blocks as Memry writes them to the note file, minus
 *   each task's `{task:<id>}`. The id means nothing outside Memry, and the
 *   paste back keeps the task through `blocknote/html`.
 *
 * Next to them goes the note the blocks came from, so a paste into another
 * note or vault can bring their attachments along (`paste-attachments.ts`).
 *
 * `blocknote/html` matters for the paste back. Without it BlockNote's paste
 * handler sniffs `text/plain`, finds markdown and parses that instead of the
 * HTML, so a coloured run or a callout would come back as plain text.
 *
 * @module note/content-area/block-clipboard
 */

/* oxlint-disable typescript/no-explicit-any -- Memry's editors carry
   different block schemas; the menu types them as `<any, any, any>`. */

import { nodeToBlock, type Block } from '@blocknote/core'
import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { stripTaskBlockSuffixes } from '@memry/shared/task-block'
import type { PastedAttachmentSource } from '../../../../../generated/bindings'
import { createLogger } from '@/lib/logger'
import { collectBlockNodesById } from './block-batch-ops'
import { serializeBlocksPreservingBlanks } from './markdown-utils'
import { attachmentSourceOf, writeAttachmentSource } from './paste-attachments'
import { getBlockSelection } from './marquee-block-registry'
import { topLevelSelectedBlockIds } from './hooks/use-block-marquee-selection'

const log = createLogger('BlockClipboard')

export interface BlockClipboardData {
  blocknoteHTML: string
  html: string
  markdown: string
  attachmentSource: PastedAttachmentSource | null
}

interface ClipboardView {
  state: { doc: ProseMirrorNode }
  serializeForClipboard: (slice: Slice) => { dom: HTMLElement }
}

/**
 * Block ids a Copy from `blockId`'s handle copies: the whole marquee selection
 * when the block is part of it, otherwise the block alone. A selected child of
 * a selected parent drops out, since copying the parent already carries it.
 * Returned in document order.
 */
export function blockIdsToCopy(editor: any, blockId: string): string[] {
  const selected = getBlockSelection(editor)?.getIds() ?? []
  if (!selected.includes(blockId)) return [blockId]
  const document = Array.isArray(editor.document) ? editor.document : []
  const ids = topLevelSelectedBlockIds(document, new Set(selected))
  return ids.length > 0 ? ids : [blockId]
}

/**
 * The three clipboard flavours for `blockIds`, each block with its children.
 * Null when no id resolves to a block in the editor.
 */
export async function buildBlockClipboard(
  editor: any,
  blockIds: readonly string[]
): Promise<BlockClipboardData | null> {
  const view: ClipboardView | undefined = editor.prosemirrorView
  if (!view) return null

  const doc = view.state.doc
  const matches = collectBlockNodesById(doc, blockIds)
  const blocks: Block[] = []
  const nodes: ProseMirrorNode[] = []
  for (const id of blockIds) {
    const match = matches.get(id)
    if (!match) continue
    nodes.push(match.node)
    blocks.push(nodeToBlock(match.node, doc))
  }
  if (blocks.length === 0 || nodes.length === 0) return null

  // A closed slice of whole block nodes: what a NodeSelection on one block
  // yields, extended to several. Unlike a text selection between the blocks it
  // cannot slide into a neighbour when the first or last block has no text
  // (an image, a file).
  const slice = new Slice(Fragment.fromArray(nodes), 0, 0)
  const blocknoteHTML = view.serializeForClipboard(slice).dom.innerHTML
  const html: string = editor.blocksToHTMLLossy(blocks)
  const markdown = stripTaskBlockSuffixes(
    (await serializeBlocksPreservingBlanks(editor, blocks)).trim()
  )

  return { blocknoteHTML, html, markdown, attachmentSource: attachmentSourceOf(editor) }
}

/**
 * Write the flavours to the system clipboard.
 *
 * `navigator.clipboard.write` only accepts standard types, so the
 * `blocknote/html` flavour needs a synchronous copy event. The listener sits on
 * `window` in the capture phase and stops the event there: the marquee hook's
 * document listener and ProseMirror's own copy handler would otherwise replace
 * the data with whatever they think is selected. If no copy event fires, the
 * standard flavours still go through the async API.
 */
export async function writeBlockClipboard(data: BlockClipboardData): Promise<void> {
  let written = false
  const onCopy = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return
    event.stopImmediatePropagation()
    event.preventDefault()
    event.clipboardData.clearData()
    event.clipboardData.setData('blocknote/html', data.blocknoteHTML)
    event.clipboardData.setData('text/html', data.html)
    event.clipboardData.setData('text/plain', data.markdown)
    writeAttachmentSource(event.clipboardData, data.attachmentSource)
    written = true
  }

  window.addEventListener('copy', onCopy, true)
  try {
    // oxlint-disable-next-line typescript/no-deprecated -- only a synchronous copy command fires the copy event that carries the blocknote/html flavour; the async clipboard API rejects custom types
    document.execCommand('copy')
  } finally {
    window.removeEventListener('copy', onCopy, true)
  }
  if (written) return

  log.debug('Copy event did not fire; writing standard clipboard flavours only')
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/html': new Blob([data.html], { type: 'text/html' }),
      'text/plain': new Blob([data.markdown], { type: 'text/plain' })
    })
  ])
}

/**
 * Copy from `blockId`'s handle. Returns false when there was nothing to copy.
 * Throws when the clipboard write fails.
 */
export async function copyBlocksFromMenu(editor: any, blockId: string): Promise<boolean> {
  const data = await buildBlockClipboard(editor, blockIdsToCopy(editor, blockId))
  if (!data) return false
  await writeBlockClipboard(data)
  return true
}
