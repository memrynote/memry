/**
 * Pure DOM HTML-to-Markdown walker for clipboard HTML pasted into the sticky
 * textarea. Emits portable CommonMark for headings, paragraphs, lists
 * (including nested and todo lists), blockquotes, code blocks, tables, and
 * inline formatting.
 */

const TEXT_NODE = 3
const ELEMENT_NODE = 1

const INLINE_TAGS = new Set([
  'br',
  'strong',
  'b',
  'em',
  'i',
  'del',
  's',
  'strike',
  'mark',
  'code',
  'a',
  'time',
  'span',
  'sub',
  'sup',
  'u',
  'small',
  'font',
  'big',
  'abbr',
  'q',
  'cite',
  'label',
  'input',
  'kbd',
  'samp',
  'var',
  'ins',
  'dfn',
  'bdi',
  'bdo',
  'wbr',
  'data'
])

const INLINE_BLOCK_SEPARATORS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'section',
  'article',
  'header',
  'main'
])

function isElementNode(node: Node): node is Element {
  return node.nodeType === ELEMENT_NODE
}

function isInlineNode(node: ChildNode): boolean {
  if (node.nodeType === TEXT_NODE) return true
  if (!isElementNode(node)) return false
  return INLINE_TAGS.has(node.tagName.toLowerCase())
}

/** Convert an element's children into CommonMark markdown. */
export function clipboardHtmlToMarkdown(root: Element): string {
  return renderBlocks(root).trim()
}

function renderBlocks(parent: Element): string {
  const parts: string[] = []
  let inline = ''
  const flushInline = (): void => {
    const trimmed = inline.trim()
    if (trimmed) parts.push(trimmed)
    inline = ''
  }
  for (const node of Array.from(parent.childNodes)) {
    if (isInlineNode(node)) {
      inline += renderInlineNode(node)
      continue
    }
    if (!isElementNode(node)) continue
    flushInline()
    const md = renderBlock(node)
    if (md.trim()) parts.push(md.trim())
  }
  flushInline()
  return parts.join('\n\n')
}

function renderBlock(el: Element): string {
  const tag = el.tagName.toLowerCase()
  switch (tag) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const text = renderInline(el)
        .replace(/[ \t]*(?:\r\n?|\n)+[ \t]*/g, ' ')
        .trim()
      return text ? `${'#'.repeat(Number(tag[1]))} ${text}` : ''
    }
    case 'p':
      return renderInline(el).trim()
    case 'ul':
    case 'ol':
      return renderList(el, tag === 'ol')
    case 'blockquote':
      return renderBlockquote(el)
    case 'pre':
      return renderCode(el)
    case 'hr':
      return '---'
    case 'figure':
      return renderFigure(el)
    case 'table':
      return renderTable(el)
    case 'img':
      return renderImage(el)
    case 'header':
    case 'div':
    case 'article':
    case 'section':
    case 'main':
    default:
      return renderBlocks(el)
  }
}

function collectOwnedListBlocks(root: Element): Element[] {
  const blocks: Element[] = []
  const walk = (el: Element): void => {
    for (const child of Array.from(el.children)) {
      const tag = child.tagName.toLowerCase()
      if (tag === 'ul' || tag === 'ol' || tag === 'pre') {
        blocks.push(child)
      } else if (tag !== 'li') {
        walk(child)
      }
    }
  }
  walk(root)
  return blocks
}

function renderList(listEl: Element, ordered: boolean): string {
  const lines: string[] = []
  let itemIndex = 0
  let lastListIndent = ''

  for (const child of Array.from(listEl.children)) {
    const childTag = child.tagName.toLowerCase()
    if (childTag === 'ul' || childTag === 'ol') {
      const nestedMd = renderList(child, childTag === 'ol')
      if (nestedMd) {
        for (const line of nestedMd.split('\n')) {
          lines.push(line ? lastListIndent + line : '')
        }
      }
      continue
    }
    if (childTag !== 'li') continue

    const ownedBlocks = collectOwnedListBlocks(child)
    const skip = new Set(ownedBlocks)
    const nestedLists = ownedBlocks.filter((b) => {
      const tag = b.tagName.toLowerCase()
      return tag === 'ul' || tag === 'ol'
    })
    const todo = parseTodo(child, nestedLists)
    const marker = todo ? (todo.checked ? '- [x]' : '- [ ]') : ordered ? `${itemIndex + 1}.` : '-'
    const blockIndent = ' '.repeat(marker.length + 1)
    const listIndent = ' '.repeat(todo ? 2 : marker.length + 1)
    const text = renderInlineExcept(child, skip).trim().replace(/ *\n+/g, `  \n${blockIndent}`)
    itemIndex += 1
    lines.push(text ? `${marker} ${text}` : marker)

    lastListIndent = listIndent
    for (const block of ownedBlocks) {
      const blockTag = block.tagName.toLowerCase()
      if (blockTag === 'pre') {
        for (const line of renderCode(block).split('\n')) {
          lines.push(line ? blockIndent + line : '')
        }
      } else {
        const nestedMd = renderList(block, blockTag === 'ol')
        if (nestedMd) {
          for (const line of nestedMd.split('\n')) {
            lines.push(line ? listIndent + line : '')
          }
        }
      }
    }
  }
  return lines.join('\n')
}

function parseTodo(li: Element, nested: Element[]): { checked: boolean } | null {
  const ownMatch = (selector: string): Element | null =>
    Array.from(li.querySelectorAll(selector)).find(
      (el) => !nested.some((list) => list.contains(el))
    ) ?? null

  const input = ownMatch('input[type="checkbox"]')
  const box = ownMatch('.checkbox')
  const isTodo =
    !!input ||
    !!box ||
    li.classList.contains('to-do') ||
    Boolean(li.parentElement?.classList.contains('to-do-list'))
  if (!isTodo) return null

  const checked = input
    ? input.hasAttribute('checked')
    : box
      ? box.classList.contains('checkbox-on')
      : false
  return { checked }
}

function renderBlockquote(el: Element): string {
  const inner = renderBlocks(el).trim()
  if (!inner) return ''
  return inner
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')
}

function maxBacktickRun(text: string): number {
  let max = 0
  let run = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '`') {
      run += 1
      if (run > max) max = run
    } else {
      run = 0
    }
  }
  return max
}

function extractPreText(node: Node): string {
  if (node.nodeType === TEXT_NODE) return node.textContent ?? ''
  if (!isElementNode(node)) return ''
  if (node.tagName.toLowerCase() === 'br') return '\n'
  let out = ''
  for (const child of Array.from(node.childNodes)) {
    out += extractPreText(child)
  }
  return out
}

function renderCode(pre: Element): string {
  const codeEl = pre.querySelector('code') ?? pre
  const text = extractPreText(codeEl).replace(/\n$/, '')
  const langClass = `${codeEl.className} ${pre.className}`.match(/language-([\w-]+)/)
  const lang = langClass ? langClass[1].toLowerCase() : ''
  const fence = '`'.repeat(Math.max(3, maxBacktickRun(text) + 1))
  return `${fence}${lang}\n${text}\n${fence}`
}

function wrapInlineCode(text: string): string {
  if (!text) return ''
  const normalized = text.replace(/\r\n?|\n/g, ' ')
  const delim = '`'.repeat(maxBacktickRun(normalized) + 1)
  const needsPad =
    normalized.startsWith('`') ||
    normalized.endsWith('`') ||
    (normalized.startsWith(' ') && normalized.endsWith(' ') && /[^ ]/.test(normalized))
  return needsPad ? `${delim} ${normalized} ${delim}` : `${delim}${normalized}${delim}`
}

function renderFigure(fig: Element): string {
  const img = fig.querySelector('img')
  if (img) return renderImage(img)
  return renderBlocks(fig)
}

const toLine = (r: string[]): string => `| ${r.join(' | ')} |`

function renderTable(table: Element): string {
  const rows = Array.from(table.querySelectorAll('tr'))
  if (rows.length === 0) return ''
  const matrix = rows.map((row) =>
    Array.from(row.querySelectorAll('th, td')).map((cell) =>
      renderInline(cell).replace(/\n/g, ' ').replace(/\|/g, '\\|').trim()
    )
  )
  const cols = Math.max(...matrix.map((r) => r.length))
  if (cols === 0) return ''
  const pad = (r: string[]): string[] => [...r, ...Array(cols - r.length).fill('')]
  const header = pad(matrix[0])
  const divider = Array(cols).fill('---')
  const bodyRows = matrix.slice(1).map(pad)
  return [toLine(header), toLine(divider), ...bodyRows.map(toLine)].join('\n')
}

function wrapEmphasis(marker: string, inner: string): string {
  const trimmedStart = inner.trimStart()
  if (!trimmedStart) return inner
  const leading = inner.slice(0, inner.length - trimmedStart.length)
  const core = trimmedStart.trimEnd()
  const trailing = trimmedStart.slice(core.length)
  return `${leading}${marker}${core}${marker}${trailing}`
}

const EMPTY_SKIP: ReadonlySet<Element> = new Set()

function renderInline(el: Element): string {
  return renderInlineExcept(el, EMPTY_SKIP, false)
}

function renderInlineExcept(
  el: Element,
  skip: ReadonlySet<Element>,
  escapeBrackets = false
): string {
  let out = ''
  let prevWasBlockSep = false
  for (const node of Array.from(el.childNodes)) {
    if (isElementNode(node) && skip.has(node)) continue
    const isBlockSep =
      isElementNode(node) && INLINE_BLOCK_SEPARATORS.has(node.tagName.toLowerCase())
    let piece = renderInlineNode(node, skip, escapeBrackets)
    if (!piece) continue
    if (out.endsWith(' ') && piece.startsWith(' ')) {
      piece = piece.replace(/^ +/, '')
      if (!piece) continue
    }
    if (
      (isBlockSep || prevWasBlockSep) &&
      out.trim().length > 0 &&
      !/\s$/.test(out) &&
      !/^\s/.test(piece)
    ) {
      out += ' '
    }
    out += piece
    prevWasBlockSep = isBlockSep
  }
  return out
}

function renderInlineNode(
  node: ChildNode,
  skip: ReadonlySet<Element> = EMPTY_SKIP,
  escapeBrackets = false
): string {
  if (node.nodeType === TEXT_NODE) {
    const text = node.textContent ?? ''
    return escapeBrackets ? text.replace(/[\\[\]]/g, '\\$&') : text
  }
  if (!isElementNode(node)) return ''

  const tag = node.tagName.toLowerCase()
  switch (tag) {
    case 'br':
      return '\n'
    case 'strong':
    case 'b':
      return wrapEmphasis('**', renderInlineExcept(node, skip, escapeBrackets))
    case 'em':
    case 'i':
      return wrapEmphasis('*', renderInlineExcept(node, skip, escapeBrackets))
    case 'del':
    case 's':
    case 'strike':
      return wrapEmphasis('~~', renderInlineExcept(node, skip, escapeBrackets))
    case 'mark':
      return wrapEmphasis('==', renderInlineExcept(node, skip, escapeBrackets))
    case 'code':
      return wrapInlineCode(node.textContent ?? '')
    case 'a':
      return renderAnchor(node)
    case 'img':
      return renderImage(node)
    case 'input':
      return ''
    case 'time': {
      const text = (node.textContent ?? '').replace(/@/g, '')
      return escapeBrackets ? text.replace(/[\\[\]]/g, '\\$&') : text
    }
    default:
      if (node.classList.contains('checkbox')) return ''
      return renderInlineExcept(node, skip, escapeBrackets)
  }
}

function renderAnchor(a: Element): string {
  const href = (a.getAttribute('href') ?? '').trim().replace(/ /g, '%20')
  const isAllowedHref = /^(https?:\/\/|mailto:)/i.test(href)
  const raw =
    renderInlineExcept(a, EMPTY_SKIP, isAllowedHref) ||
    (isAllowedHref ? (a.textContent ?? '').replace(/[\\[\]]/g, '\\$&') : (a.textContent ?? ''))
  const trimmedStart = raw.trimStart()
  if (!trimmedStart) return ''
  const leading = raw.slice(0, raw.length - trimmedStart.length).replace(/\r\n?|\n/g, ' ')
  const coreRaw = trimmedStart.trimEnd()
  const trailing = trimmedStart.slice(coreRaw.length).replace(/\r\n?|\n/g, ' ')
  const core = coreRaw.replace(/[ \t]*(?:\r\n?|\n)+[ \t]*/g, ' ')
  if (!isAllowedHref) return `${leading}${core}${trailing}`
  const plainTrimmed = (a.textContent ?? '').trim()
  if (plainTrimmed === href && !a.querySelector('img')) {
    return `${leading}${href}${trailing}`
  }
  return `${leading}[${core}](${href})${trailing}`
}

function renderImage(img: Element): string {
  const src = (img.getAttribute('src') ?? '').trim().replace(/ /g, '%20')
  const alt = (img.getAttribute('alt') ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\[\]]/g, '\\$&')
  if (/^https?:\/\//i.test(src) && alt) {
    return `![${alt}](${src})`
  }
  return ''
}
