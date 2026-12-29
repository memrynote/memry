/* oxlint-disable typescript/no-explicit-any */

import { blockToNode, type Block, type BlockNoteEditor } from '@blocknote/core'
import {
  DOMParser,
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type ResolvedPos
} from '@tiptap/pm/model'
import {
  AllSelection,
  NodeSelection,
  Selection,
  TextSelection,
  type EditorState,
  type Transaction
} from '@tiptap/pm/state'
import {
  getRelativeSelection,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
  type ProsemirrorBinding
} from 'y-prosemirror'
import { createLogger } from '@/lib/logger'
import { parseMarkdownPreservingBlanks } from './markdown-utils'
import { normalizeNoteBlocks } from './normalize-note-blocks'
import { adoptPastedAttachments, attachmentPasteSource } from './paste-attachments'

const log = createLogger('PasteMarkdown')

type Editor = BlockNoteEditor<any, any, any>

/**
 * Past this, a paste stops waiting for the note parser and lands through
 * BlockNote's. The note parser asks the host for the note's path and for any
 * pasted `![[image]]`, and a request the host never answers would otherwise hold
 * every later paste in the editor behind it.
 */
const NOTE_PARSE_TIMEOUT_MS = 5000

/**
 * The selection a paste was made in. A ProseMirror selection is mapped through
 * every change to the document. A collaborative editor's is kept as Yjs
 * relative positions instead, because y-prosemirror applies a synced edit by
 * replacing the whole document, which maps any position inside it to the end.
 */
type PasteTarget =
  | { kind: 'mapped'; selection: Selection }
  | {
      kind: 'synced'
      binding: ProsemirrorBinding
      selection: ReturnType<typeof getRelativeSelection>
    }

/**
 * A paste still being prepared, aimed at the selection it was made in, so it
 * lands there wherever the caret is by the time it lands.
 */
interface PendingPaste {
  target: PasteTarget
}

/** Puts a prepared paste into the document at `target`. */
type Landing = (target: Selection) => void

type PasteKind = 'markdown' | 'blocks'

/**
 * One editor's pastes, landing in the order they were made. Preparing one is
 * asynchronous: the note parser is, and the host resolves the note's path, any
 * pasted `![[image]]`, and the attachments of blocks pasted from another note
 * against the vault. Without the queue a callout pasted before a sentence
 * could land after it, because a callout takes longer to parse.
 */
interface PasteQueue {
  last: Promise<void>
  pending: PendingPaste[]
}

const queues = new WeakMap<Editor, PasteQueue>()

/**
 * Runs BlockNote's paste with Memry's markdown parser in place of BlockNote's,
 * and with the attachment refs of blocks copied from another note rewritten
 * for this one (`paste-attachments.ts`).
 *
 * BlockNote decides which clipboard flavour a paste reads: `blocknote/html`
 * from another Memry editor, files, a code block's literal text, a web page's
 * HTML, or `text/plain` read as markdown when nothing richer is there or when
 * it looks like markdown. That choice stays BlockNote's. What changes is the
 * markdown parse: BlockNote's own parser builds a quote reading `[!note]`,
 * paragraphs reading `$$`, and a plain image for a YouTube line, where the
 * note file holding the same bytes opens as a callout, a math block and an
 * embed. Pasted markdown goes through the parser the editor loads notes with
 * instead, so it builds the same blocks the note would after a save and reload.
 *
 * The flavour choice is captured by catching BlockNote's `pasteMarkdown` and
 * `pasteHTML` calls for the length of the default handler, since BlockNote
 * does not export the markdown sniffing it bases the choice on.
 */
export function pasteWithNoteMarkdown(
  editor: Editor,
  defaultPaste: () => boolean | undefined,
  resolveNotePath?: () => Promise<string | undefined>,
  clipboard?: DataTransfer | null,
  noteId?: string
): boolean | undefined {
  let markdown: string | null = null
  // A holder, not a `let`: TypeScript does not see the callback assign it.
  const pasted: { html?: { html: string; raw: boolean } } = {}
  editor.pasteMarkdown = (text: string) => {
    markdown = text
  }
  editor.pasteHTML = (html: string, raw = false) => {
    pasted.html = { html, raw }
  }
  let handled: boolean | undefined
  try {
    handled = defaultPaste()
  } finally {
    // Uncovers BlockNote's own methods on the prototype again.
    Reflect.deleteProperty(editor, 'pasteMarkdown')
    Reflect.deleteProperty(editor, 'pasteHTML')
  }
  if (markdown !== null) {
    const text: string = markdown
    queuePaste(editor, 'markdown', text.length, async () => {
      const blocks = await parseNoteMarkdown(editor, text, resolveNotePath)
      return blocks.length > 0 ? (target) => pasteBlocks(editor, blocks, target) : null
    })
  }
  if (pasted.html) {
    const { html, raw } = pasted.html
    // `raw` is BlockNote's own `blocknote/html` flavour, which carries blocks
    // as Memry wrote them, attachment refs included.
    const source = raw ? attachmentPasteSource(clipboard, html, noteId) : null
    if (source && noteId) {
      queuePaste(editor, 'blocks', html.length, async () => {
        const adopted = await adoptPastedAttachments(html, source, noteId)
        return adopted === null ? null : (target) => pasteHTMLAt(editor, adopted, target)
      })
    } else if (
      !pasteCalloutText(editor, editor.prosemirrorState.selection, pasted.html, clipboard)
    ) {
      editor.pasteHTML(html, raw)
    }
  }
  return handled
}

function queuePaste(
  editor: Editor,
  kind: PasteKind,
  length: number,
  prepare: () => Promise<Landing | null>
): void {
  const queue = queueFor(editor)
  const paste: PendingPaste = { target: captureTarget(editor.prosemirrorState) }
  queue.pending.push(paste)
  queue.last = queue.last.then(() => landPaste(editor, queue, paste, kind, length, prepare))
}

async function landPaste(
  editor: Editor,
  queue: PasteQueue,
  paste: PendingPaste,
  kind: PasteKind,
  length: number,
  prepare: () => Promise<Landing | null>
): Promise<void> {
  try {
    const land = await prepare()
    // Opening another note remounts the editor, so a note switch lands here too.
    if (editor._tiptapEditor.isDestroyed) {
      log.warn('Dropped a paste: its editor closed before the paste was prepared', {
        kind,
        length
      })
      return
    }
    if (!land) return
    const state = editor.prosemirrorState
    const target = resolveTarget(state, paste.target)
    // A paste made before this one landed, at the same caret, follows it
    // there, as it would have if this one had landed at once.
    const followers = queue.pending.filter(
      (other) => other !== paste && resolveTarget(state, other.target).eq(target)
    )
    land(target)
    // A typing hold refused the paste and replays it on release at `target`,
    // so the followers keep theirs and land after it.
    if (editor.prosemirrorState.doc === state.doc) return
    for (const follower of followers) follower.target = captureTarget(editor.prosemirrorState)
  } catch (error) {
    log.error('Pasting failed', { kind, length, error })
  } finally {
    queue.pending.splice(queue.pending.indexOf(paste), 1)
  }
}

/** BlockNote's own `blocknote/html` paste, made at `target`. */
function pasteHTMLAt(editor: Editor, html: string, target: Selection): void {
  const view = editor.prosemirrorView
  view.dispatch(view.state.tr.setSelection(target))
  editor.pasteHTML(html, true)
}

function queueFor(editor: Editor): PasteQueue {
  const existing = queues.get(editor)
  if (existing) return existing
  const queue: PasteQueue = { last: Promise.resolve(), pending: [] }
  editor._tiptapEditor.on('transaction', ({ transaction, appendedTransactions }) => {
    for (const tr of [transaction, ...appendedTransactions]) {
      if (!tr.docChanged) continue
      for (const paste of queue.pending) {
        const { target } = paste
        if (target.kind === 'mapped') {
          paste.target = { kind: 'mapped', selection: target.selection.map(tr.doc, tr.mapping) }
        }
      }
    }
  })
  queues.set(editor, queue)
  return queue
}

async function parseNoteMarkdown(
  editor: Editor,
  markdown: string,
  resolveNotePath?: () => Promise<string | undefined>
): Promise<Block<any, any, any>[]> {
  const parse = async (): Promise<Block<any, any, any>[]> => {
    const notePath = await resolveNotePath?.()
    return normalizeNoteBlocks(
      await parseMarkdownPreservingBlanks(editor, markdown, notePath),
      markdown
    )
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no result after ${NOTE_PARSE_TIMEOUT_MS} ms`)),
      NOTE_PARSE_TIMEOUT_MS
    )
  })
  try {
    return await Promise.race([parse(), timeout])
  } catch (error) {
    log.error('Parsing pasted markdown as note blocks failed, using BlockNote parser', {
      length: markdown.length,
      error
    })
    return editor.tryParseMarkdownToBlocks(markdown)
  } finally {
    clearTimeout(timer)
  }
}

function captureTarget(state: EditorState): PasteTarget {
  // y-prosemirror's plugin state is untyped; `binding` is the field it documents.
  const binding: ProsemirrorBinding | undefined = ySyncPluginKey.getState(state)?.binding
  return binding
    ? { kind: 'synced', binding, selection: getRelativeSelection(binding, state) }
    : { kind: 'mapped', selection: state.selection }
}

/** The target's selection in `state`, rebuilt as y-prosemirror rebuilds the caret after a synced edit. */
function resolveTarget(state: EditorState, target: PasteTarget): Selection {
  if (target.kind === 'mapped') return target.selection
  const { binding, selection } = target
  const { doc } = state
  if (selection.type === 'all') return new AllSelection(doc)
  const [anchor, head] = [selection.anchor, selection.head].map((position) => {
    const pos = relativePositionToAbsolutePosition(
      binding.doc,
      binding.type,
      position,
      binding.mapping
    )
    return pos === null ? null : Math.min(pos, doc.content.size)
  })
  if (anchor == null || head == null) {
    log.warn('The place a markdown paste was made is gone from the note; pasting at the caret')
    return state.selection
  }
  if (selection.type === 'node' && doc.resolve(anchor).nodeAfter) {
    return NodeSelection.create(doc, anchor)
  }
  return TextSelection.between(doc.resolve(anchor), doc.resolve(head))
}

/** HTML can express a gap with paragraphs, <br> tags, or both. Fill missing
 * breaks from text/plain only if the visible text agrees with the HTML. */
function restoreBlankLines(nodes: ProseMirrorNode[], plain: string): ProseMirrorNode[] {
  const result: ProseMirrorNode[] = []
  const text = plain.replaceAll('\u00a0', ' ')
  let offset = 0
  while (text[offset] === '\n') offset++
  for (const node of nodes) {
    if (node.type.name === 'hardBreak') {
      if (text[offset] === '\n') offset++
    } else {
      const previous = result.at(-1)
      if (previous?.type.name === 'hardBreak') {
        while (text[offset] === '\n') {
          result.push(previous)
          offset++
        }
      }
      if (!node.isText || !text.startsWith(node.textContent.replaceAll('\u00a0', ' '), offset))
        return nodes
      offset += node.textContent.length
    }
    result.push(node)
  }
  while (text[offset] === '\n') offset++
  return offset === text.length ? result : nodes
}

/** A paragraph boundary inside a callout is a line break, not the end of the callout. */
function pasteCalloutText(
  editor: Editor,
  target: Selection,
  source: ProseMirrorNode[] | { html: string; raw: boolean },
  clipboard?: DataTransfer | null
): boolean {
  const { $from, $to } = target
  if ($from.parent.type.name !== 'callout' || !$from.sameParent($to)) return false

  const view = editor.prosemirrorView
  const { schema } = view.state
  const markdown = Array.isArray(source)
  let containers: readonly ProseMirrorNode[]
  let plain = ''
  if (markdown) {
    containers = source
  } else if (source.raw) {
    // Native slices preserve repeated spaces. The external HTML parser collapses them.
    const template = document.createElement('template')
    template.innerHTML = source.html
    const slice = DOMParser.fromSchema(schema).parseSlice(template.content, {
      preserveWhitespace: true
    })
    // Text selections include the group. The block menu copies its children directly.
    const group = slice.content.firstChild
    containers =
      slice.content.childCount === 1 && group?.type.name === 'blockGroup'
        ? group.content.content
        : slice.content.content
  } else {
    containers = editor.tryParseHTMLToBlocks(source.html).map((block) => blockToNode(block, schema))
    plain = clipboard?.getData('text/plain') ?? ''
  }
  if (containers.length < 2) return false
  const lineBreak = schema.nodes.hardBreak.create()
  const nodes: ProseMirrorNode[] = []
  for (const [index, container] of containers.entries()) {
    const paragraph = container.firstChild
    if (container.childCount !== 1 || paragraph?.type.name !== 'paragraph') return false
    if (index > 0) {
      nodes.push(lineBreak)
      // Markdown consumes one blank line between non-empty paragraphs.
      if (markdown && paragraph.content.size) nodes.push(lineBreak)
    }
    // An empty HTML paragraph can contain a placeholder <br>.
    if (
      !markdown &&
      !source.raw &&
      paragraph.childCount === 1 &&
      paragraph.firstChild?.type === lineBreak.type
    )
      continue
    // The paragraph wrapper goes away, so its colors become inline marks.
    const colors = ['textColor', 'backgroundColor'].flatMap((name) => {
      const value = paragraph.attrs[name]
      return value && value !== 'default' ? [schema.mark(name, { stringValue: value })] : []
    })
    paragraph.forEach((node) => {
      let marks = node.marks
      for (const color of colors) {
        if (node.isText && !color.type.isInSet(marks)) marks = color.addToSet(marks)
      }
      nodes.push(node.mark(marks))
    })
  }
  const content = plain.includes('\n\n') ? restoreBlankLines(nodes, plain) : nodes
  const tr = view.state.tr
    .setSelection(target)
    .replaceSelection(new Slice(Fragment.from(content), 0, 0))
  view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
  return true
}

/**
 * Pastes `blocks` at `target` as one paste transaction, so one undo step
 * takes it back.
 *
 * A first or last block that is plain text opens into the text at the caret,
 * as BlockNote's markdown paste does: a pasted sentence lands inline, and a
 * first paragraph joins the text before the caret. A callout, math block or
 * table on the first edge is a block of its own, and ProseMirror would nest it
 * under the paragraph holding the caret, because a block container is
 * `defining`. That paragraph is split at the caret instead, and the blocks go
 * between its halves, or before or after it when the caret is at an end.
 *
 * A selected block is replaced by the pasted blocks. Its children, and those of
 * a block whose end the paste replaces, move to the last pasted block, as they
 * do when BlockNote's own paste ends in text.
 */
function pasteBlocks(editor: Editor, blocks: Block<any, any, any>[], target: Selection): void {
  const view = editor.prosemirrorView
  const { schema } = view.state
  const tr = view.state.tr.setSelection(target)
  const containers = blocksFor(tr.selection.$from, blocks).map((block) =>
    blockToNode(block, schema)
  )
  if (pasteCalloutText(editor, target, containers)) return
  const selected = selectedBlock(tr.selection)
  if (selected) {
    const content = Fragment.from(withChildren(containers, childGroup(selected.node)))
    tr.replaceWith(selected.pos, selected.pos + selected.node.nodeSize, content)
    tr.setSelection(Selection.near(tr.doc.resolve(selected.pos + content.size), -1))
  } else {
    if (!tr.selection.empty) tr.deleteSelection()
    const { $from } = tr.selection
    const openStart = openDepth(containers[0], 'start')
    if (openStart > 1 || !$from.parent.isTextblock || $from.parent.content.size === 0) {
      const openEnd = openDepth(containers.at(-1), 'end')
      // A closed last block leaves the rest of the caret's block behind as a
      // block of its own; with no text left, it would be an empty block
      // holding the children.
      const atEnd = $from.parent.isTextblock && $from.parentOffset === $from.parent.content.size
      const children = openEnd === 1 && atEnd ? childGroup($from.node($from.depth - 1)) : null
      if (children) tr.delete($from.after(), $from.after() + children.nodeSize)
      const group = schema.nodes.blockGroup.create(null, withChildren(containers, children))
      tr.replaceSelection(new Slice(Fragment.from(group), openStart, openEnd))
    } else {
      const pos = blockBoundaryAtCaret(tr)
      const fragment = Fragment.from(containers)
      tr.insert(pos, fragment)
      tr.setSelection(Selection.near(tr.doc.resolve(pos + fragment.size), -1))
    }
  }
  view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
}

/**
 * A column cannot hold a column list, so pasted columns give their blocks, in
 * reading order, to the column holding the caret.
 */
function blocksFor($pos: ResolvedPos, blocks: Block<any, any, any>[]): Block<any, any, any>[] {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === 'column') {
      return blocks.flatMap((block) =>
        block.type === 'columnList'
          ? block.children.flatMap((column: Block<any, any, any>) => column.children)
          : [block]
      )
    }
  }
  return blocks
}

/** The block container a node selection holds, whole or by its content. */
function selectedBlock(selection: Selection): { pos: number; node: ProseMirrorNode } | null {
  if (!(selection instanceof NodeSelection)) return null
  if (selection.node.type.name === 'blockContainer') {
    return { pos: selection.from, node: selection.node }
  }
  const { $from } = selection
  return $from.parent.type.name === 'blockContainer'
    ? { pos: $from.before(), node: $from.parent }
    : null
}

/** A block container's nested blocks, if it has any. */
function childGroup(container: ProseMirrorNode): ProseMirrorNode | null {
  return container.childCount > 1 ? container.lastChild : null
}

/** `containers`, with `children` nested under the last one after its own. */
function withChildren(
  containers: ProseMirrorNode[],
  children: ProseMirrorNode | null
): ProseMirrorNode[] {
  const last = containers.at(-1)
  if (!children) return containers
  // A column list nests no blocks, so they follow it instead.
  if (last?.type.name !== 'blockContainer') return [...containers, ...children.content.content]
  const own = childGroup(last)
  const group = own ? own.copy(own.content.append(children.content)) : children
  return [...containers.slice(0, -1), last.copy(Fragment.from([last.child(0), group]))]
}

/** Block group, then block container and text block when the edge block is plain text. */
function openDepth(container: ProseMirrorNode | undefined, side: 'start' | 'end'): number {
  const content = container?.firstChild
  const hasChildren = (container?.childCount ?? 0) > 1
  const textEdge = content?.isTextblock && !content.type.spec.isolating
  return textEdge && (side === 'start' || !hasChildren) ? 3 : 1
}

/**
 * The position between two blocks nearest the caret in a non-empty text
 * block: before its block, after it, or between the halves of a split.
 */
function blockBoundaryAtCaret(tr: Transaction): number {
  const { $from } = tr.selection
  const container = $from.depth - 1
  if ($from.parentOffset === 0) return $from.before(container)
  if ($from.parentOffset === $from.parent.content.size) return $from.after(container)
  tr.split($from.pos, 2)
  return $from.pos + 2
}
