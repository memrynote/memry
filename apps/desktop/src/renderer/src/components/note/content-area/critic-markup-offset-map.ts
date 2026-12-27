import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

interface OffsetMap {
  sourceToEditor: Array<number | null>
  editorToSource: Array<number | null>
}

interface ProseMirrorDocLike {
  content?: { size?: number }
  nodeSize?: number
  descendants?(f: (node: ProseMirrorNode, pos: number) => boolean | void): void
  textBetween?(
    from: number,
    to: number,
    blockSeparator?: string,
    leafText?: (leafNode: ProseMirrorNode) => string
  ): string
}

interface DocOffsetIndex {
  maxPos: number
  totalLength: number
  count: number
  startPos: Int32Array
  endPos: Int32Array
  endOffset: Int32Array
}

// Keyed by immutable ProseMirror document node identity so entries GC as soon
// as a transaction replaces the doc.
const docOffsetIndexCache = new WeakMap<ProseMirrorDocLike, DocOffsetIndex>()

function buildDocOffsetIndex(doc: ProseMirrorDocLike): DocOffsetIndex | null {
  if (typeof doc?.descendants !== 'function') return null
  const cached = docOffsetIndexCache.get(doc)
  if (cached) return cached

  const maxPos = proseMirrorDocContentSize(doc)
  let cap = 64
  let startPos = new Int32Array(cap)
  let endPos = new Int32Array(cap)
  let endOffset = new Int32Array(cap)
  let count = 0
  let offset = 0
  let firstBlock = true

  const pushSegment = (start: number, end: number, nextOffset: number): void => {
    if (count === cap) {
      cap *= 2
      const nextStart = new Int32Array(cap)
      const nextEnd = new Int32Array(cap)
      const nextOff = new Int32Array(cap)
      nextStart.set(startPos)
      nextEnd.set(endPos)
      nextOff.set(endOffset)
      startPos = nextStart
      endPos = nextEnd
      endOffset = nextOff
    }
    startPos[count] = start
    endPos[count] = end
    endOffset[count] = nextOffset
    count++
  }

  // Mirrors `Fragment.textBetween(0, targetPos, '\n', atomText)`:
  // every descendant with `pos < targetPos` is visited in pre-order; block
  // separators trigger at `pos + 1` for `node.isBlock && ((node.isLeaf && leafLen > 0) || node.isTextblock)`.
  doc.descendants((node, pos) => {
    if (node.isText) {
      const len = node.text?.length ?? 0
      if (len > 0) {
        offset += len
        pushSegment(pos + 1, pos + len, offset)
      }
      return
    }

    const leafLen = node.isLeaf ? atomText(node).length : 0
    let delta = leafLen
    if (node.isBlock && ((node.isLeaf && leafLen > 0) || node.isTextblock)) {
      if (firstBlock) {
        firstBlock = false
      } else {
        delta += 1
      }
    }
    if (delta > 0) {
      offset += delta
      pushSegment(pos + 1, pos + 1, offset)
    }
  })

  const index: DocOffsetIndex = {
    maxPos,
    totalLength: offset,
    count,
    startPos: startPos.subarray(0, count),
    endPos: endPos.subarray(0, count),
    endOffset: endOffset.subarray(0, count)
  }
  docOffsetIndexCache.set(doc, index)
  return index
}

export function markdownSourceOffsetToEditorOffset(
  markdown: string,
  sourceOffset: number
): number | null {
  if (sourceOffset < 0 || sourceOffset > markdown.length) return null
  return buildOffsetMap(markdown).sourceToEditor[sourceOffset] ?? null
}

/** The editor text `markdown[start, end)` renders as: `**bold** x` gives `bold x`. */
export function markdownSourceRangeEditorText(
  markdown: string,
  start: number,
  end: number
): string | null {
  if (start < 0 || end < start || end > markdown.length) return null
  return editorTextBetween(markdown, buildOffsetMap(markdown), start, end)
}

/**
 * The editor text a slice of markdown shows when the text around it is not at
 * hand: `start **bold` shows `start bold`. Of a link or code span the slice
 * cuts through, only the words show.
 */
export function markdownSliceEditorText(slice: string): string {
  const shown = editorTextBetween(slice, computeOffsetMap(slice), 0, slice.length) ?? slice
  return shown
    .replace(/^([^[\]]*)\]\([^)\s]*\)/, '$1')
    .replace(/^([^[\]]*)\]\]/, '$1')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)$/, '$1')
    .replace(/!?\[([^\]]*)$/, '$1')
    .replaceAll('`', '')
}

function editorTextBetween(
  markdown: string,
  map: OffsetMap,
  start: number,
  end: number
): string | null {
  const from = map.sourceToEditor[start]
  const to = map.sourceToEditor[end]
  if (from === null || to === null) return null
  let text = ''
  for (let offset = from; offset < to; offset++) {
    const source = map.editorToSource[offset]
    if (source === null || source === undefined) return null
    text += markdown[source]
  }
  return text
}

export function editorOffsetToMarkdownSourceOffset(
  markdown: string,
  editorOffset: number
): number | null {
  if (editorOffset < 0) return null
  const map = buildOffsetMap(markdown)
  const trailingSeparatorStart = trailingNewlineRunStart(markdown)
  if (
    trailingSeparatorStart !== null &&
    map.sourceToEditor[trailingSeparatorStart] === editorOffset &&
    map.sourceToEditor[markdown.length] === editorOffset
  ) {
    return trailingSeparatorStart
  }
  return map.editorToSource[editorOffset] ?? null
}

export function proseMirrorDocPosToEditorOffset(
  doc: ProseMirrorDocLike,
  targetPos: number
): number | null {
  const index = buildDocOffsetIndex(doc)
  if (!index) {
    const maxPos = proseMirrorDocContentSize(doc)
    if (targetPos < 0 || targetPos > maxPos) return null
    return proseMirrorTextBetween(doc, 0, targetPos).length
  }
  if (targetPos < 0 || targetPos > index.maxPos) return null
  const { count, startPos, endPos, endOffset } = index
  if (count === 0 || targetPos < startPos[0]) return 0

  let low = 0
  let high = count - 1
  let idx = 0
  while (low <= high) {
    const mid = (low + high) >>> 1
    if (startPos[mid] <= targetPos) {
      idx = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }

  if (targetPos >= endPos[idx]) return endOffset[idx]
  const prevOffset = idx === 0 ? 0 : endOffset[idx - 1]
  return prevOffset + (targetPos - startPos[idx] + 1)
}

export function editorOffsetToProseMirrorDocPos(
  doc: ProseMirrorDocLike,
  editorOffset: number
): number | null {
  const index = buildDocOffsetIndex(doc)
  if (!index) {
    const maxPos = proseMirrorDocContentSize(doc)
    const fullLength = proseMirrorTextBetween(doc, 0, maxPos).length
    if (editorOffset < 0 || editorOffset > fullLength) return null

    let low = 0
    let high = maxPos
    let best = maxPos

    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      const length = proseMirrorTextBetween(doc, 0, mid).length
      if (length >= editorOffset) {
        best = mid
        high = mid - 1
      } else {
        low = mid + 1
      }
    }

    return best
  }

  if (editorOffset < 0 || editorOffset > index.totalLength) return null
  if (editorOffset === 0) return 0

  const { count, startPos, endPos, endOffset } = index
  let low = 0
  let high = count - 1
  let idx = count - 1
  while (low <= high) {
    const mid = (low + high) >>> 1
    if (endOffset[mid] >= editorOffset) {
      idx = mid
      high = mid - 1
    } else {
      low = mid + 1
    }
  }

  if (startPos[idx] === endPos[idx]) return startPos[idx]
  const prevOffset = idx === 0 ? 0 : endOffset[idx - 1]
  return startPos[idx] + (editorOffset - prevOffset - 1)
}

export function proseMirrorVisibleText(doc: ProseMirrorDocLike): string {
  return proseMirrorTextBetween(doc, 0, proseMirrorDocContentSize(doc))
}

// The decorations map every mark through the same text on every editor
// transaction, and the text changes far less often than that.
let lastOffsetMap: { markdown: string; map: OffsetMap } | null = null

function buildOffsetMap(markdown: string): OffsetMap {
  if (lastOffsetMap?.markdown !== markdown) {
    lastOffsetMap = { markdown, map: computeOffsetMap(markdown) }
  }
  return lastOffsetMap.map
}

function computeOffsetMap(markdown: string): OffsetMap {
  const sourceToEditor: Array<number | null> = Array(markdown.length + 1).fill(null)
  const editorToSource: Array<number | null> = []

  let source = 0
  let editor = 0
  let atLineStart = true

  const markSource = (index: number): void => {
    if (index >= 0 && index <= markdown.length) sourceToEditor[index] = editor
  }

  const markEditor = (offset: number, index: number): void => {
    editorToSource[offset] = index
  }

  const skipHidden = (length: number): void => {
    for (let offset = 0; offset <= length; offset++) {
      sourceToEditor[source + offset] = editor
    }
    source += length
    markEditor(editor, source)
  }

  const emitVisible = (char: string, sourceIndex: number): void => {
    sourceToEditor[sourceIndex] = editor
    markEditor(editor, sourceIndex)
    editor++
    sourceToEditor[sourceIndex + 1] = editor
    markEditor(editor, sourceIndex + 1)
  }

  markSource(0)
  markEditor(0, 0)

  while (source < markdown.length) {
    if (atLineStart) {
      const prefixLength = markdownLinePrefixLengthAt(markdown, source)
      if (prefixLength > 0) {
        skipHidden(prefixLength)
      }
      atLineStart = false
      if (source >= markdown.length) break
    }

    const wikiLink = readWikiLink(markdown, source)
    if (wikiLink) {
      skipHidden(wikiLink.openLength)
      for (let index = wikiLink.labelStart; index < wikiLink.labelEnd; index++) {
        emitVisible(markdown[index], index)
      }
      source = wikiLink.end
      sourceToEditor[source] = editor
      markEditor(editor, source)
      continue
    }

    const markdownLink = readMarkdownLink(markdown, source)
    if (markdownLink) {
      skipHidden(markdownLink.openLength)
      for (let index = markdownLink.labelStart; index < markdownLink.labelEnd; index++) {
        emitVisible(markdown[index], index)
      }
      source = markdownLink.end
      sourceToEditor[source] = editor
      markEditor(editor, source)
      continue
    }

    const codeSpan = readCodeSpan(markdown, source)
    if (codeSpan) {
      skipHidden(codeSpan.openLength)
      for (let index = codeSpan.contentStart; index < codeSpan.contentEnd; index++) {
        emitVisible(markdown[index], index)
      }
      source = codeSpan.end
      sourceToEditor[source] = editor
      markEditor(editor, source)
      continue
    }

    const char = markdown[source]

    if (char === '\n') {
      const runStart = source
      while (source < markdown.length && markdown[source] === '\n') source++
      const runLength = source - runStart
      // An interior run of N newlines renders as max(1, N-1) editor separators:
      // the real BlockNote doc keeps one empty paragraph per blank line, each
      // adding its own '\n' to doc.textBetween. A single '\n' between blocks
      // (tight list items) still projects to one separator, so the floor is 1.
      // The old "always one separator" collapse drifted every offset after a
      // multi-blank gap by N-2, silently mis-anchoring deletions/substitutions.
      // Leading and trailing runs keep the single-separator collapse handled
      // elsewhere.
      const isInterior = editor > 0 && source < markdown.length
      const separatorCount = isInterior ? Math.max(1, runLength - 1) : 0
      for (let offset = 0; offset <= runLength; offset++) {
        sourceToEditor[runStart + offset] = editor + Math.min(offset, separatorCount)
      }
      for (let step = 0; step < separatorCount; step++) {
        markEditor(editor + step, runStart + step)
      }
      editor += separatorCount
      markEditor(editor, source)
      atLineStart = true
      continue
    }

    if (isInlineFormattingMarker(char)) {
      const runLength = inlineMarkerRunLength(markdown, source)
      skipHidden(runLength)
      continue
    }

    if (markdown.startsWith('<!--', source)) {
      const end = markdown.indexOf('-->', source + 4)
      if (end !== -1) {
        skipHidden(end + 3 - source)
        continue
      }
    }

    emitVisible(char, source)
    source++
  }

  sourceToEditor[markdown.length] = editor
  markEditor(editor, markdown.length)

  return { sourceToEditor, editorToSource }
}

const LINE_PREFIX_RE = /#{1,6}\s+|>\s?|-\s+\[[ xX]\]\s+|(?:[-*+]|\d+\.)\s+/y

function markdownLinePrefixLengthAt(markdown: string, source: number): number {
  LINE_PREFIX_RE.lastIndex = source
  const match = LINE_PREFIX_RE.exec(markdown)
  return match ? match[0].length : 0
}

function readWikiLink(
  markdown: string,
  source: number
): { openLength: number; labelStart: number; labelEnd: number; end: number } | null {
  if (!markdown.startsWith('[[', source)) return null
  const close = markdown.indexOf(']]', source + 2)
  if (close === -1) return null
  const pipe = markdown.indexOf('|', source + 2)
  const hasAlias = pipe !== -1 && pipe < close
  return {
    openLength: hasAlias ? pipe + 1 - source : 2,
    labelStart: hasAlias ? pipe + 1 : source + 2,
    labelEnd: close,
    end: close + 2
  }
}

function readMarkdownLink(
  markdown: string,
  source: number
): { openLength: number; labelStart: number; labelEnd: number; end: number } | null {
  const isImage = markdown.startsWith('![', source)
  if (!isImage && markdown[source] !== '[') return null

  const labelStart = source + (isImage ? 2 : 1)
  const labelEnd = markdown.indexOf(']', labelStart)
  if (labelEnd === -1 || markdown[labelEnd + 1] !== '(') return null

  const destinationEnd = markdown.indexOf(')', labelEnd + 2)
  if (destinationEnd === -1) return null

  return {
    openLength: isImage ? 2 : 1,
    labelStart,
    labelEnd,
    end: destinationEnd + 1
  }
}

function readCodeSpan(
  markdown: string,
  source: number
): { openLength: number; contentStart: number; contentEnd: number; end: number } | null {
  if (markdown[source] !== '`') return null

  let tickCount = 0
  while (markdown[source + tickCount] === '`') tickCount++

  const close = markdown.indexOf('`'.repeat(tickCount), source + tickCount)
  if (close === -1) return null

  return {
    openLength: tickCount,
    contentStart: source + tickCount,
    contentEnd: close,
    end: close + tickCount
  }
}

function isInlineFormattingMarker(char: string): boolean {
  return char === '*' || char === '_' || char === '~'
}

function inlineMarkerRunLength(markdown: string, source: number): number {
  const char = markdown[source]
  let length = 0
  while (markdown[source + length] === char && length < 3) length++
  return length
}

function trailingNewlineRunStart(markdown: string): number | null {
  if (!markdown.endsWith('\n')) return null
  let index = markdown.length
  while (index > 0 && markdown[index - 1] === '\n') index--
  return index
}

function proseMirrorDocContentSize(doc: ProseMirrorDocLike): number {
  return doc?.content?.size ?? Math.max(0, (doc?.nodeSize ?? 2) - 2)
}

function proseMirrorTextBetween(doc: ProseMirrorDocLike, from: number, to: number): string {
  return doc?.textBetween?.(from, to, '\n', atomText) ?? ''
}

/**
 * The text buildOffsetMap counts for a leaf node. A wiki link and a tag are
 * atoms with no spec.leafText, so a bare textBetween emits nothing for them
 * while the map counts their label, and every offset after them would shift.
 */
function atomText(node: ProseMirrorNode): string {
  const { leafText } = node.type.spec
  if (leafText) return leafText(node)
  if (node.type.name === 'wikiLink') {
    const { alias, target } = node.attrs as { alias?: string; target?: string }
    return alias || target || ''
  }
  if (node.type.name === 'hashTag') return `#${(node.attrs as { tag?: string }).tag ?? ''}`
  return ''
}
