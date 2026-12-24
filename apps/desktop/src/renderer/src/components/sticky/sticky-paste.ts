import { normalizeAppleConvertedSpaces } from '@/components/note/content-area/normalize-apple-converted-spaces'
import { clipboardHtmlToMarkdown } from './html-to-markdown'

const DROPPED_HTML_SELECTOR = 'style, script, noscript, meta, link, title, svg, template'
const SEMANTIC_HTML_SELECTOR =
  'h1, h2, h3, h4, h5, h6, ul, ol, pre, blockquote, table, strong, b, em, i, del, s, strike, mark, a[href], code, hr, img[src]'
const PARAGRAPH_HTML_SELECTOR = 'p, br'

const MARKDOWN_PATTERNS = [
  /^ {0,3}#{1,6} \S/m,
  /^ {0,3}(?:```|~~~)/m,
  /(?:^|\n)[ \t]{0,4}(?:[-*+]|\d+[.)]) [^\n]+\n[ \t]{0,4}(?:[-*+]|\d+[.)]) /,
  /^[ \t]{0,4}[-*+] \[[ xX]\] /m,
  /\[[^[\]\n]+\]\(https?:\/\/[^)\s]+\)/,
  /\*\*[^*\n]+\*\*/,
  /`[^`\n]+`/,
  /^ {0,3}> \S/m,
  /^[ \t]*\|[ \t]*:?-{3,}:?[ \t]*\|/m
]

const UNICODE_BULLET_LINE = /^([ \t]*)[•◦▪▫●○][ \t]+/gm
const HAS_UNICODE_BULLET_LINE = /^[ \t]*[•◦▪▫●○][ \t]+/m

export interface StickyClipboardData {
  readonly types: ReadonlyArray<string> | DOMStringList
  getData(format: string): string
}

function hasClipboardType(types: ReadonlyArray<string> | DOMStringList, target: string): boolean {
  for (let i = 0; i < types.length; i++) {
    if (types[i] === target) return true
  }
  return false
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function normalizePlainText(text: string): string {
  return normalizeLineEndings(text).replace(UNICODE_BULLET_LINE, '$1- ')
}

function looksLikeMarkdown(text: string): boolean {
  if (!text.trim()) return false
  return MARKDOWN_PATTERNS.some((pattern) => pattern.test(text))
}

/**
 * Strip raw Windows CF_HTML header lines before the first `<` tag without
 * slicing at `<!--StartFragment-->` comments (Chromium places those inside
 * enclosing `<ul>`, `<pre><code>`, and `<h3>` elements) and without dropping
 * leading text from bare fragments such as `Hello <strong>world</strong>`.
 */
function stripCfHtmlHeader(html: string): string {
  if (!/^Version:\d/i.test(html)) return html
  const firstTag = html.indexOf('<')
  return firstTag > 0 ? html.slice(firstTag) : html
}

function isElement(node: ChildNode): node is Element {
  return node.nodeType === 1
}

function isNormalWeightWrapper(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  if (tag !== 'b' && tag !== 'strong') return false
  const style = el.getAttribute('style') ?? ''
  return /font-weight\s*:\s*(?:normal|400)\b/i.test(style)
}

/**
 * Google Docs wraps copied fragments in `<b style="font-weight:normal">...</b>`,
 * which would otherwise cause the converter to treat block children as inline
 * bold text. Unwrap those neutral wrappers before walking the tree.
 */
function unwrapNormalWeightWrappers(root: Element): void {
  for (const el of Array.from(root.querySelectorAll('b, strong'))) {
    if (!isNormalWeightWrapper(el)) continue
    const parent = el.parentNode
    if (!parent) continue
    while (el.firstChild) parent.insertBefore(el.firstChild, el)
    parent.removeChild(el)
  }
}

/**
 * Collapse source formatting whitespace in HTML text nodes outside `<pre>` and
 * `<code>` so pretty-printed clipboard HTML does not leave stray line breaks
 * inside paragraphs or leading spaces right after `<br>`.
 */
function normalizeHtmlWhitespace(root: Element): void {
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === 3) {
      if (node.nodeValue && /[\t\r\n\f]| {2,}/.test(node.nodeValue)) {
        node.nodeValue = node.nodeValue.replace(/[ \t\r\n\f]+/g, ' ')
      }
      const prev = node.previousSibling
      if (prev && isElement(prev) && prev.tagName.toLowerCase() === 'br' && node.nodeValue) {
        node.nodeValue = node.nodeValue.trimStart()
      }
      continue
    }
    if (!isElement(node)) continue
    const tag = node.tagName.toLowerCase()
    if (tag === 'pre' || tag === 'code') continue
    normalizeHtmlWhitespace(node)
  }
}

function parseClipboardBody(html: string): HTMLElement {
  const normalized = normalizeAppleConvertedSpaces(stripCfHtmlHeader(html))
  const doc = new DOMParser().parseFromString(normalized, 'text/html')
  for (const el of Array.from(doc.body.querySelectorAll(DROPPED_HTML_SELECTOR))) {
    el.remove()
  }
  unwrapNormalWeightWrappers(doc.body)
  normalizeHtmlWhitespace(doc.body)
  return doc.body
}

function hasSemanticHtml(body: HTMLElement): boolean {
  return body.querySelector(SEMANTIC_HTML_SELECTOR) !== null
}

function hasParagraphHtml(body: HTMLElement): boolean {
  return body.querySelector(PARAGRAPH_HTML_SELECTOR) !== null
}

/**
 * Extract clean markdown from clipboard data pasted into the sticky textarea.
 *
 * Preserves VS Code and Memry (`blocknote/html`) plain text directly, converts
 * semantic HTML from ChatGPT and web pages into CommonMark so paragraphs,
 * headings, lists, and code blocks survive, prefers markdown or plain text
 * ahead of wrapper-only `<div>`/`<span>` HTML, and normalizes line endings and
 * unicode bullets. Returns null when the clipboard holds no text flavor.
 */
export function extractStickyPasteText(clipboard: StickyClipboardData): string | null {
  if (hasClipboardType(clipboard.types, 'vscode-editor-data')) {
    const plain = clipboard.getData('text/plain')
    return plain ? normalizeLineEndings(plain) : null
  }

  if (hasClipboardType(clipboard.types, 'blocknote/html')) {
    const plain = clipboard.getData('text/plain')
    if (plain) return normalizeLineEndings(plain)
  }

  if (hasClipboardType(clipboard.types, 'text/markdown')) {
    const markdown = clipboard.getData('text/markdown')
    if (markdown) return normalizeLineEndings(markdown)
  }

  const plain = clipboard.getData('text/plain')
  const html = clipboard.getData('text/html')

  if (html.trim()) {
    const body = parseClipboardBody(html)
    if (hasSemanticHtml(body)) {
      const converted = clipboardHtmlToMarkdown(body)
      if (converted) {
        return !body.querySelector('ul, ol, pre')
          ? converted.replace(UNICODE_BULLET_LINE, '$1- ')
          : converted
      }
    } else if (looksLikeMarkdown(plain)) {
      return normalizeLineEndings(plain)
    } else if (plain && HAS_UNICODE_BULLET_LINE.test(plain)) {
      return normalizePlainText(plain)
    } else if (hasParagraphHtml(body) || !plain) {
      const converted = clipboardHtmlToMarkdown(body)
      if (converted) return converted
    }
  }

  if (looksLikeMarkdown(plain)) {
    return normalizeLineEndings(plain)
  }

  return plain ? normalizePlainText(plain) : null
}
