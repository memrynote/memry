/**
 * Export Utilities
 *
 * Provides utilities for exporting notes to PDF and HTML formats.
 *
 * @module lib/export-utils
 */

import { marked } from 'marked'
import { maskRawHtmlForExport } from '@memry/editor-schema/html-export'
import { stripTaskBlockSuffixes } from '@memry/shared/task-block'
import { replaceWikiLinks } from '@memry/shared/wiki-target'
import { maskMarkdownCode, replaceMarkdownComments } from '@memry/shared/markdown-code'
import { scanFootnotes } from '@memry/shared/footnotes'
import type { CustomIconRow } from '@memry/db-schema/schema/custom-icons'
import { sanitizeSvgBytes } from '@memry/shared/sanitize-svg'
import { resolveIconColor } from '@memry/contracts/icon-colors'

// ============================================================================
// Types
// ============================================================================

export interface NoteExportData {
  id: string
  title: string
  content: string
  /** The stored note icon: a bare emoji, `icon:<Name>` or `custom:<id>`. */
  emoji?: string | null
  /** Optional icon badge color id from `@memry/contracts/icon-colors`. */
  iconColor?: string | null
  tags: string[]
  created: Date
  modified: Date
}

export interface RenderOptions {
  /** Include metadata section (emoji, tags, dates) */
  includeMetadata?: boolean
  /** Page size for PDF export */
  pageSize?: 'A4' | 'Letter' | 'Legal'
  /**
   * Looks up an uploaded icon by id, for a note whose icon is `custom:<id>`.
   * Without it, or when the icon is gone, the header shows no icon.
   */
  findCustomIcon?: (id: string) => ExportCustomIcon | undefined
  /**
   * Looks up a HugeIcons glyph by export name, for a note whose icon is
   * `icon:<Name>`. Without it, or for an unknown name, the header shows no icon.
   */
  findLibraryIcon?: (name: string) => ExportLibraryIcon | undefined
  /** Keep each task's `{task:<id>}` suffix. Off by default: a reader has no use for it. */
  includeTaskMarkers?: boolean
}

/** The parts of a stored custom icon an export needs. */
export type ExportCustomIcon = Pick<CustomIconRow, 'ext' | 'data'>

/** A HugeIcons glyph: SVG child elements as `[tag, attributes]` pairs. */
export type ExportLibraryIcon = ReadonlyArray<
  readonly [string, Readonly<Record<string, string | number>>]
>

// ============================================================================
// Markdown to HTML Conversion
// ============================================================================

/**
 * Configure marked for safe rendering
 */
marked.setOptions({
  gfm: true, // GitHub Flavored Markdown
  breaks: true // Convert \n to <br>
})

/**
 * Convert markdown content to HTML.
 * Handles wiki-links by converting them to plain text spans.
 *
 * HTML and `%% … %%` comments are left out first, Memry's own markers and the
 * links hidden in them included (FB-011): a reader of the export sees neither.
 * Link syntax in code stays as written (BBF-47).
 *
 * Stripping keeps the source's blocks (BBF-87). A comment that opens an HTML
 * block with text after it leaves an empty `<!---->`, so that text stays in a
 * block that ends on its line instead of joining or opening another block. A
 * `<!--` that is text, such as the `<!-- b` in `<!-- a --> <!-- b`, is
 * escaped, and so is one that never closes (BBF-98): left raw, the browser
 * would read a comment and hide the rest.
 *
 * Raw HTML the editor shows as text (`<script>`, `<kbd>`, `<iframe>`) is
 * exported as that text, and the tags the editor handles lose any handler or
 * script address (`maskRawHtmlForExport`). The export is a file the user opens
 * and hands on, so a pasted `<script>` must not run in it.
 */
export function markdownToHtml(markdown: string): string {
  const uncommented = replaceMarkdownComments(
    markdown,
    (_source, _wholeLine, blockGoesOn) => (blockGoesOn ? '<!---->' : ''),
    '&lt;!--'
  )
  const { markdown: masked, finish } = maskRawHtmlForExport(uncommented)
  const { body, notes } = renderFootnotes(replaceProseWikiLinks(masked))

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- marked returns string | Promise<string> only when async mode is on, which this module never enables
  return finish((marked.parse(body) as string) + notes)
}

/**
 * Wiki links outside code as spans. `maskMarkdownCode` keeps offsets and turns
 * code into spaces, so every run where mask and source agree is prose; inside
 * code those runs hold only spaces and cannot contain a link.
 */
function replaceProseWikiLinks(markdown: string): string {
  const masked = maskMarkdownCode(markdown)
  let out = ''
  for (let start = 0, end = 0; start < markdown.length; start = end) {
    const prose = masked[start] === markdown[start]
    while (end < markdown.length && (masked[end] === markdown[end]) === prose) end++
    const run = markdown.slice(start, end)
    out += prose ? replaceWikiLinks(run, (label) => `<span class="wiki-link">${label}</span>`) : run
  }
  return out
}

/**
 * Footnotes as numbered superscripts and a Notes list at the end with
 * back-links (BBF-24). Every definition line leaves the body, referenced or
 * not, because `marked` has no footnotes and prints it in place as raw syntax.
 */
function renderFootnotes(markdown: string): { body: string; notes: string } {
  const { references, definitions } = scanFootnotes(markdown)
  if (definitions.length === 0) return { body: markdown, notes: '' }

  const uses = new Map<number, number>()
  const edits = [
    ...references.map(({ number, start, end }) => {
      const use = (uses.get(number) ?? 0) + 1
      uses.set(number, use)
      const id = use === 1 ? `fnref-${number}` : `fnref-${number}-${use}`
      return {
        start,
        end,
        text: `<sup class="footnote-ref"><a href="#fn-${number}" id="${id}">${number}</a></sup>`
      }
    }),
    ...definitions.map(({ start, end }) => ({ start, end, text: '' }))
  ].toSorted((a, b) => b.start - a.start)

  let body = markdown
  for (const { start, end, text } of edits) body = body.slice(0, start) + text + body.slice(end)

  const items = definitions
    .filter((definition): definition is typeof definition & { number: number } =>
      Boolean(definition.number)
    )
    .toSorted((a, b) => a.number - b.number)
    .map(
      ({ number, text }) =>
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- marked returns string | Promise<string> only when async mode is on, which this module never enables
        `<li id="fn-${number}">${marked.parseInline(text) as string} <a href="#fnref-${number}" class="footnote-backref" aria-label="Back to reference ${number}">\u21a9</a></li>`
    )
  const notes =
    items.length === 0
      ? ''
      : `<section class="footnotes">\n<h2>Notes</h2>\n<ol>\n${items.join('\n')}\n</ol>\n</section>\n`
  return { body, notes }
}

/**
 * Escape HTML special characters
 */
export function escapeHtml(text: string): string {
  const htmlEscapes: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }
  return text.replace(/[&<>"']/g, (char) => htmlEscapes[char] || char)
}

// The note `emoji` column holds a bare emoji, a library icon (`icon:<Name>`) or
// an uploaded image (`custom:<id>`). Restated from the renderer's
// `emoji-icon-utils.ts`, which is not importable here.
const LIBRARY_ICON_PREFIX = 'icon:'
const CUSTOM_ICON_PREFIX = 'custom:'

function customIconDataUri({ ext, data }: ExportCustomIcon): string | null {
  if (ext === 'png') return `data:image/png;base64,${data}`
  if (ext === 'svg') {
    // The row is synced input and can predate the sanitizer, and the export is
    // a file the user hands on, so it gets the same inert bytes as the disk copy.
    const svg = sanitizeSvgBytes(Buffer.from(data, 'base64'))
    return svg ? `data:image/svg+xml;base64,${svg.toString('base64')}` : null
  }
  return null
}

/**
 * A HugeIcons glyph as inline SVG, drawn the way the renderer's `HugeiconsIcon`
 * draws it: a 24px viewBox stroked in `currentColor`. React-style attribute
 * names (`strokeWidth`) become SVG ones (`stroke-width`).
 */
function libraryIconSvg(icon: ExportLibraryIcon): string {
  const children = icon
    .map(([tag, attrs]) => {
      const attributes = Object.entries(attrs)
        .filter(([name]) => name !== 'key')
        .map(([name, value]) => {
          const svgName = name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)
          return ` ${escapeHtml(svgName)}="${escapeHtml(String(value))}"`
        })
        .join('')
      return `<${escapeHtml(tag)}${attributes}/>`
    })
    .join('')
  return `<svg class="note-emoji" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="48" height="48" fill="none" color="currentColor" aria-hidden="true">${children}</svg>`
}

/**
 * The header markup for a note's stored icon.
 *
 * An uploaded image travels inside the document as a `data:` URI, the way
 * `inlineExportImages` carries the body's images. A library icon is drawn as
 * inline SVG. An icon that cannot be resolved is left out: its reference is
 * not text to print.
 */
function renderNoteIcon(
  value: string | null | undefined,
  iconColor: string | null | undefined,
  { findCustomIcon, findLibraryIcon }: RenderOptions
): string {
  if (!value) return ''
  let inner = ''
  if (value.startsWith(LIBRARY_ICON_PREFIX)) {
    const icon = findLibraryIcon?.(value.slice(LIBRARY_ICON_PREFIX.length))
    inner = icon ? libraryIconSvg(icon) : ''
  } else if (value.startsWith(CUSTOM_ICON_PREFIX)) {
    const icon = findCustomIcon?.(value.slice(CUSTOM_ICON_PREFIX.length))
    const src = icon ? customIconDataUri(icon) : null
    inner = src ? `<img class="note-emoji" src="${escapeHtml(src)}" alt="">` : ''
  } else {
    inner = `<span class="note-emoji">${escapeHtml(value)}</span>`
  }
  if (!inner) return ''
  const tone = resolveIconColor(iconColor).light
  return `<span class="note-emoji-badge" style="background-color:${tone.bg};border-color:${tone.border};color:${tone.fg}">${inner}</span>`
}

/**
 * Format date for display
 */
function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
}

// ============================================================================
// Embedded Styles
// ============================================================================

/**
 * Get embedded CSS styles for exported HTML/PDF.
 * Uses a clean, print-friendly light theme.
 */
export function getEmbeddedStyles(): string {
  return `
    /* Reset and Base */
    *, *::before, *::after {
      box-sizing: border-box;
    }

    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      font-size: 16px;
      line-height: 1.6;
      color: #1a1a1a;
      background: #ffffff;
      margin: 0;
      padding: 40px;
      max-width: 800px;
      margin: 0 auto;
    }

    /* Note Header */
    .note-header {
      margin-bottom: 32px;
      padding-bottom: 24px;
      border-bottom: 1px solid #e5e5e5;
    }

    .note-emoji-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 64px;
      height: 64px;
      border-radius: 14px;
      border: 1px solid;
      margin-bottom: 16px;
      print-color-adjust: exact;
      -webkit-print-color-adjust: exact;
    }

    .note-emoji {
      font-size: 36px;
      line-height: 1;
      display: block;
    }

    img.note-emoji,
    svg.note-emoji {
      width: 36px;
      height: 36px;
      object-fit: contain;
      margin: 0;
      border-radius: 6px;
    }

    .note-title {
      font-size: 32px;
      font-weight: 700;
      margin: 0 0 16px 0;
      color: #0a0a0a;
      line-height: 1.2;
    }

    .note-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      font-size: 14px;
      color: #666;
    }

    .note-meta-item {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .note-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
    }

    .tag {
      display: inline-block;
      padding: 4px 10px;
      background: #f0f0f0;
      border-radius: 4px;
      font-size: 13px;
      color: #555;
    }

    /* Content */
    .note-content {
      line-height: 1.7;
    }

    /* Headings */
    h1, h2, h3, h4, h5, h6 {
      margin-top: 32px;
      margin-bottom: 16px;
      font-weight: 600;
      line-height: 1.3;
      color: #0a0a0a;
    }

    h1 { font-size: 28px; }
    h2 { font-size: 24px; border-bottom: 1px solid #eee; padding-bottom: 8px; }
    h3 { font-size: 20px; }
    h4 { font-size: 18px; }
    h5 { font-size: 16px; }
    h6 { font-size: 14px; color: #666; }

    /* Paragraphs */
    p {
      margin: 0 0 16px 0;
    }

    /* Links */
    a {
      color: #0066cc;
      text-decoration: none;
    }

    a:hover {
      text-decoration: underline;
    }

    /* Wiki links (internal links shown as plain text) */
    .wiki-link {
      color: #0066cc;
      background: #f0f7ff;
      padding: 1px 4px;
      border-radius: 3px;
    }

    /* Footnotes */
    .footnote-ref {
      font-size: 0.75em;
      line-height: 0;
    }

    .footnotes {
      margin-top: 32px;
      padding-top: 16px;
      border-top: 1px solid #e5e5e5;
      font-size: 14px;
      color: #444;
    }

    .footnotes h2 {
      font-size: 16px;
    }

    .footnote-backref {
      text-decoration: none;
    }

    /* Lists */
    ul, ol {
      margin: 0 0 16px 0;
      padding-left: 24px;
    }

    li {
      margin-bottom: 4px;
    }

    li > ul, li > ol {
      margin-top: 4px;
      margin-bottom: 4px;
    }

    /* Checkbox lists (task lists) */
    ul.contains-task-list {
      list-style: none;
      padding-left: 0;
    }

    li.task-list-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }

    li.task-list-item input[type="checkbox"] {
      margin-top: 5px;
    }

    /* Code */
    code {
      font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace;
      font-size: 14px;
      background: #f5f5f5;
      padding: 2px 6px;
      border-radius: 4px;
    }

    pre {
      background: #f5f5f5;
      padding: 16px;
      border-radius: 8px;
      overflow-x: auto;
      margin: 0 0 16px 0;
    }

    pre code {
      background: none;
      padding: 0;
      font-size: 14px;
      line-height: 1.5;
    }

    /* Blockquotes */
    blockquote {
      margin: 0 0 16px 0;
      padding: 12px 20px;
      border-left: 4px solid #ddd;
      background: #fafafa;
      color: #555;
    }

    blockquote p:last-child {
      margin-bottom: 0;
    }

    /* Tables */
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 0 0 16px 0;
      font-size: 15px;
    }

    th, td {
      border: 1px solid #ddd;
      padding: 10px 12px;
      text-align: left;
    }

    th {
      background: #f5f5f5;
      font-weight: 600;
    }

    tr:nth-child(even) {
      background: #fafafa;
    }

    /* Horizontal rule */
    hr {
      border: none;
      border-top: 1px solid #e5e5e5;
      margin: 32px 0;
    }

    /* Images */
    img {
      max-width: 100%;
      height: auto;
      border-radius: 8px;
      margin: 16px 0;
    }

    /* Print styles */
    @media print {
      body {
        padding: 0;
        font-size: 12pt;
      }

      .note-header {
        page-break-after: avoid;
      }

      h1, h2, h3, h4, h5, h6 {
        page-break-after: avoid;
      }

      pre, blockquote, table {
        page-break-inside: avoid;
      }

      a {
        color: #000;
        text-decoration: underline;
      }

      .wiki-link {
        background: none;
        color: #000;
      }
    }
  `
}

// ============================================================================
// HTML Document Rendering
// ============================================================================

/**
 * Render a note as a complete HTML document.
 * Used for both HTML export and PDF generation (via print-to-PDF).
 */
export function renderNoteAsHtml(note: NoteExportData, options: RenderOptions = {}): string {
  const { includeMetadata = true, includeTaskMarkers = false } = options

  const contentHtml = markdownToHtml(
    includeTaskMarkers ? note.content : stripTaskBlockSuffixes(note.content)
  )

  const metadataSection = includeMetadata
    ? `
      <div class="note-meta">
        <span class="note-meta-item">
          <strong>Created:</strong> ${formatDate(note.created)}
        </span>
        <span class="note-meta-item">
          <strong>Modified:</strong> ${formatDate(note.modified)}
        </span>
      </div>
      ${
        note.tags.length > 0
          ? `
        <div class="note-tags">
          ${note.tags.map((tag) => `<span class="tag">#${escapeHtml(tag)}</span>`).join('')}
        </div>
      `
          : ''
      }
    `
    : ''

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="generator" content="memrynote">
  <title>${escapeHtml(note.title)}</title>
  <style>${getEmbeddedStyles()}</style>
</head>
<body>
  <article>
    <header class="note-header">
      ${renderNoteIcon(note.emoji, note.iconColor, options)}
      <h1 class="note-title">${escapeHtml(note.title)}</h1>
      ${metadataSection}
    </header>
    <main class="note-content">
      ${contentHtml}
    </main>
  </article>
</body>
</html>`
}

/**
 * Sanitize a filename for safe filesystem usage.
 */
export function sanitizeFilename(filename: string): string {
  // Remove or replace characters that are invalid in filenames.
  // Only the platform-forbidden set: these outputs (PDF/HTML export defaults,
  // Evernote import folder names) are never Obsidian wikilink targets, so the
  // `[ ] # ^` widening does not belong here (it caused `..` traversal, notebook
  // collapse, and hidden-dotfile export names).
  return filename
    .replace(/[<>:"/\\|?*]/g, '') // Remove invalid chars
    .replace(/\s+/g, ' ') // Normalize whitespace
    .trim()
    .slice(0, 200) // Limit length
}
