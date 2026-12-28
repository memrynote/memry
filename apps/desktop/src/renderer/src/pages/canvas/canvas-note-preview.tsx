/**
 * Static, XSS-safe React markdown preview for idle canvas note cards.
 *
 * Walks `marked.lexer` tokens and builds React elements directly (zero
 * `dangerouslySetInnerHTML`, zero BlockNote / ProseMirror / TipTap editor
 * instances, zero `TaskPrefetchProvider` IPCs). Clicking/activating a card
 * swaps to `<EmbeddedNoteEditor>` for full interactive editing.
 */

import React, { type ReactNode } from 'react'
import { marked, type Token, type Tokens } from 'marked'
import { Check } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { createLogger } from '@/lib/logger'
import { openLink } from '@/lib/external-link-guard'
import { parseTaskBlockSuffix } from '@memry/shared/task-block'
import { CANCELED_CHECKBOX_MARKER, PLAIN_CHECKBOX_MARKER } from '@memry/shared/plain-checkbox'
import { splitWikiTarget } from '@memry/shared/wiki-target'

const log = createLogger('CanvasNotePreview')

/** Cap preview input so a multi-hundred-KB note on a clipped card stays instant. */
const MAX_PREVIEW_CHARS = 24_000
const MAX_PREVIEW_BLOCKS = 160
const MAX_PREVIEW_TABLE_ROWS = 40

const SAFE_EXTERNAL_HREF_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const SAFE_IMAGE_PROTOCOLS = new Set(['http:', 'https:', 'memry-file:'])
const HTML_COMMENT_ONLY = /^\s*<!--[\s\S]*?-->\s*$/
const CALLOUT_HEADER_RE = /^\[!([a-zA-Z0-9_-]+)\]([+-])?(?:\s+(.*))?$/
const WIKI_LINK_RE = /(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g
const LEADING_CHECKBOX_PREFIX_RE = /^\[[ xX]\](?:\s+|$)/
const NAMED_ENTITY_RE = /&(lt|gt|quot|apos|#39|#x27|mdash|ndash|hellip|nbsp|amp);/gi
const EMBED_ALT_KINDS = new Set(['bookmark', 'youtube'])

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  '#x27': "'",
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  nbsp: '\u00A0',
  amp: '&'
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-parameters -- marked's Tokens.Generic has `type: string`, which defeats discriminated-union narrowing on `token.type`
const narrow = <T extends Token>(token: Token): T => token as T

/**
 * Decodes common HTML entities in a single pass without double-decoding
 * (`&amp;lt;` -> `&lt;`, never `<`). Output is always rendered as a React text
 * child, never raw HTML.
 */
function decodeHtmlEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(NAMED_ENTITY_RE, (match, entity: string) => {
    const decoded = NAMED_ENTITIES[entity.toLowerCase()]
    return decoded ?? match
  })
}

function parseSafeUrl(rawUrl: string, allowedProtocols: ReadonlySet<string>): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    return allowedProtocols.has(parsed.protocol.toLowerCase()) ? trimmed : null
  } catch {
    return null
  }
}

function isMemryHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol.toLowerCase() === 'memry:' ? trimmed : null
  } catch {
    return null
  }
}

function normalizePreviewMarkdown(markdown: string): string {
  const truncated =
    markdown.length > MAX_PREVIEW_CHARS
      ? markdown.slice(0, Math.max(0, markdown.lastIndexOf('\n', MAX_PREVIEW_CHARS))) ||
        markdown.slice(0, MAX_PREVIEW_CHARS)
      : markdown

  const lines = truncated.replace(/\r\n?/g, '\n').split('\n')
  const normalized: string[] = []
  let inCodeBlock = false

  for (const lineBody of lines) {
    const trimmed = lineBody.trimStart()
    const isFence = trimmed.startsWith('```') || trimmed.startsWith('~~~')
    if (isFence) {
      inCodeBlock = !inCodeBlock
      normalized.push(lineBody)
      continue
    }

    if (!inCodeBlock) {
      if (HTML_COMMENT_ONLY.test(lineBody)) {
        continue
      }
      const match = lineBody.match(/(\\+)$/)
      if (match && match[1].length % 2 === 1) {
        const nextLine = lineBody.slice(0, -1)
        if (nextLine.trim() === '') {
          continue
        }
        normalized.push(nextLine)
        continue
      }
    }

    normalized.push(lineBody)
  }

  return normalized.join('\n')
}

function wikiLinkLabel(rawTarget: string, rawAlias: string | undefined): string {
  const alias = rawAlias?.trim()
  if (alias) return alias
  const target = rawTarget.trim()
  const { heading } = splitWikiTarget(target)
  return heading || target
}

function renderTextWithWikiLinks(text: string, keyPrefix: string): ReactNode {
  const decoded = decodeHtmlEntities(text)
  if (!decoded.includes('[[')) return decoded

  const out: ReactNode[] = []
  const pattern = new RegExp(WIKI_LINK_RE)
  let lastIndex = 0
  let match: RegExpExecArray | null
  let partIndex = 0

  while ((match = pattern.exec(decoded)) !== null) {
    const [full, bang, rawTarget, rawAlias] = match
    const target = rawTarget?.trim()
    if (!target) continue

    if (match.index > lastIndex) {
      out.push(decoded.slice(lastIndex, match.index))
    }
    const label = wikiLinkLabel(target, rawAlias)
    const isEmbed = bang === '!'
    out.push(
      <span
        key={`${keyPrefix}-wl-${partIndex++}`}
        data-wiki-link={isEmbed ? undefined : target}
        data-wiki-embed={isEmbed ? target : undefined}
        className={cn(
          'rounded px-1 py-0.5 font-medium',
          isEmbed ? 'bg-muted text-text-secondary' : 'bg-primary/10 text-primary'
        )}
      >
        {label}
      </span>
    )
    lastIndex = match.index + full.length
  }

  if (out.length === 0) return decoded
  if (lastIndex < decoded.length) {
    out.push(decoded.slice(lastIndex))
  }
  return out
}

function followLink(e: React.MouseEvent, href: string): void {
  e.preventDefault()
  e.stopPropagation()
  openLink(href)
}

function renderInline(tokens: Token[] | undefined, keyPrefix: string): ReactNode[] {
  if (!tokens) return []
  return tokens.map((token, i) => {
    const key = `${keyPrefix}-${i}`
    switch (token.type) {
      case 'strong':
        return (
          <strong key={key} className="font-semibold">
            {renderInline(narrow<Tokens.Strong>(token).tokens, key)}
          </strong>
        )
      case 'em':
        return (
          <em key={key} className="italic">
            {renderInline(narrow<Tokens.Em>(token).tokens, key)}
          </em>
        )
      case 'del':
        return (
          <del key={key} className="line-through opacity-75">
            {renderInline(narrow<Tokens.Del>(token).tokens, key)}
          </del>
        )
      case 'codespan':
        return (
          <code
            key={key}
            className="rounded bg-muted px-1 py-0.5 font-mono text-[0.88em] text-foreground"
          >
            {decodeHtmlEntities(narrow<Tokens.Codespan>(token).text)}
          </code>
        )
      case 'br':
        return <br key={key} />
      case 'link': {
        const link = narrow<Tokens.Link>(token)
        const children = renderInline(link.tokens, key)
        const fallbackLabel = decodeHtmlEntities(link.text)
        const externalHref = parseSafeUrl(link.href, SAFE_EXTERNAL_HREF_PROTOCOLS)
        if (externalHref) {
          return (
            <a
              key={key}
              href={externalHref}
              onClick={(e) => followLink(e, externalHref)}
              className="text-primary underline underline-offset-2 hover:opacity-80"
            >
              {children.length > 0 ? children : fallbackLabel}
            </a>
          )
        }
        // Keep internal `memry:` links styled as chips without routing them to OS `openLink`.
        const memryHref = isMemryHref(link.href)
        if (memryHref) {
          return (
            <span
              key={key}
              data-memry-link={memryHref}
              className="rounded bg-primary/10 px-1 py-0.5 font-medium text-primary"
            >
              {children.length > 0 ? children : fallbackLabel}
            </span>
          )
        }
        return <span key={key}>{children.length > 0 ? children : fallbackLabel}</span>
      }
      case 'image': {
        const img = narrow<Tokens.Image>(token)
        const altLower = img.text.trim().toLowerCase()
        if (EMBED_ALT_KINDS.has(altLower)) {
          const embedHref = parseSafeUrl(img.href, SAFE_EXTERNAL_HREF_PROTOCOLS)
          if (embedHref) {
            return (
              <a
                key={key}
                href={embedHref}
                data-preview-embed={altLower}
                onClick={(e) => followLink(e, embedHref)}
                className="my-0.5 inline-flex max-w-full truncate rounded border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-primary hover:opacity-80"
              >
                {embedHref}
              </a>
            )
          }
        }
        const safeSrc = parseSafeUrl(img.href, SAFE_IMAGE_PROTOCOLS)
        if (safeSrc) {
          return (
            <img
              key={key}
              src={safeSrc}
              alt={decodeHtmlEntities(img.text)}
              loading="lazy"
              decoding="async"
              className="my-1 max-h-32 max-w-full rounded object-contain"
            />
          )
        }
        return img.text ? (
          <span
            key={key}
            className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-text-secondary"
          >
            {decodeHtmlEntities(img.text)}
          </span>
        ) : null
      }
      case 'html': {
        const raw = narrow<Tokens.HTML>(token).raw
        if (HTML_COMMENT_ONLY.test(raw)) return null
        return <span key={key}>{raw}</span>
      }
      case 'text': {
        const t = narrow<Tokens.Text>(token)
        return t.tokens && t.tokens.length > 0 ? (
          <span key={key}>{renderInline(t.tokens, key)}</span>
        ) : (
          <React.Fragment key={key}>{renderTextWithWikiLinks(t.text, key)}</React.Fragment>
        )
      }
      case 'escape':
        return decodeHtmlEntities(narrow<Tokens.Escape>(token).text)
      case 'checkbox':
        return null
      default: {
        const raw = 'raw' in token && typeof token.raw === 'string' ? token.raw : ''
        return raw ? (
          <React.Fragment key={key}>{renderTextWithWikiLinks(raw, key)}</React.Fragment>
        ) : null
      }
    }
  })
}

function stripCheckboxMarkers(rawText: string): {
  text: string
  taskId: string | null
  canceled: boolean
} {
  // Loose task list items in `marked.lexer` retain the leading `[ ] ` / `[x] `
  // marker inside their first paragraph token; strip it once before parsing.
  const withoutBox = rawText.replace(LEADING_CHECKBOX_PREFIX_RE, '')
  const taskParsed = parseTaskBlockSuffix(withoutBox)
  if (taskParsed) {
    return { text: taskParsed.title, taskId: taskParsed.taskId, canceled: false }
  }

  let rest = withoutBox.trimEnd()
  let canceled = false
  let stripped = true
  while (stripped) {
    stripped = false
    if (!canceled && rest.endsWith(CANCELED_CHECKBOX_MARKER)) {
      canceled = true
      rest = rest.slice(0, -CANCELED_CHECKBOX_MARKER.length).trimEnd()
      stripped = true
    } else if (rest.endsWith(PLAIN_CHECKBOX_MARKER)) {
      rest = rest.slice(0, -PLAIN_CHECKBOX_MARKER.length).trimEnd()
      stripped = true
    }
  }
  return { text: rest, taskId: null, canceled }
}

function renderTaskListItem(item: Tokens.ListItem, key: string): ReactNode {
  const checked = item.checked === true
  const childBlocks: Token[] = []
  let lineText = ''
  let consumedPrimary = false

  for (const child of item.tokens) {
    if (child.type === 'checkbox' || child.type === 'space') {
      continue
    }
    if (!consumedPrimary && (child.type === 'text' || child.type === 'paragraph')) {
      consumedPrimary = true
      const primary = narrow<Tokens.Text | Tokens.Paragraph>(child)
      lineText = primary.text
      continue
    }
    childBlocks.push(child)
  }
  if (!lineText) {
    lineText = item.text.split('\n')[0] ?? ''
  }

  const { text, taskId, canceled } = stripCheckboxMarkers(lineText)
  const inlineTokens = marked.Lexer.lexInline(text)
  const struck = checked || canceled

  return (
    <li
      key={key}
      data-content-type={taskId ? 'taskBlock' : undefined}
      data-preview-task={taskId ?? undefined}
      data-checked={checked ? 'true' : 'false'}
      data-canceled={canceled ? 'true' : undefined}
      className="flex flex-col gap-0.5"
    >
      <div className="flex items-start gap-1.5">
        <span
          aria-hidden="true"
          className={cn(
            'mt-[3px] flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border',
            checked
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-background'
          )}
        >
          {checked ? <Check className="size-2.5" aria-hidden="true" /> : null}
        </span>
        <span
          className={cn('min-w-0 flex-1 break-words', struck && 'text-text-tertiary line-through')}
        >
          {renderInline(inlineTokens, `${key}-t`)}
        </span>
      </div>
      {childBlocks.length > 0 ? (
        <div className="flex flex-col gap-0.5 ps-5">{renderBlocks(childBlocks, `${key}-sub`)}</div>
      ) : null}
    </li>
  )
}

function renderListItem(item: Tokens.ListItem, key: string): ReactNode {
  if (item.task) {
    return renderTaskListItem(item, key)
  }
  const inlineParts: ReactNode[] = []
  const nestedBlocks: Token[] = []
  item.tokens.forEach((child, idx) => {
    const childKey = `${key}-c${idx}`
    if (child.type === 'list') {
      nestedBlocks.push(child)
    } else if (child.type === 'text' || child.type === 'paragraph') {
      const t = narrow<Tokens.Text | Tokens.Paragraph>(child)
      inlineParts.push(
        <React.Fragment key={childKey}>
          {t.tokens && t.tokens.length > 0
            ? renderInline(t.tokens, childKey)
            : renderTextWithWikiLinks(t.text, childKey)}
        </React.Fragment>
      )
    } else {
      nestedBlocks.push(child)
    }
  })
  return (
    <li key={key} className="break-words">
      {inlineParts}
      {nestedBlocks.length > 0 ? (
        <div className="mt-0.5">{renderBlocks(nestedBlocks, `${key}-n`)}</div>
      ) : null}
    </li>
  )
}

function renderHeading(token: Tokens.Heading, key: string): ReactNode {
  const children = renderInline(token.tokens, key)
  switch (token.depth) {
    case 1:
      return (
        <h1
          key={key}
          className="mt-1.5 text-[15px] leading-snug font-bold text-foreground first:mt-0"
        >
          {children}
        </h1>
      )
    case 2:
      return (
        <h2
          key={key}
          className="mt-1.5 text-[14px] leading-snug font-semibold text-foreground first:mt-0"
        >
          {children}
        </h2>
      )
    case 3:
      return (
        <h3
          key={key}
          className="mt-1 text-[13px] leading-snug font-semibold text-foreground first:mt-0"
        >
          {children}
        </h3>
      )
    default:
      return (
        <h4
          key={key}
          className="mt-1 text-[12px] leading-snug font-semibold text-foreground first:mt-0"
        >
          {children}
        </h4>
      )
  }
}

function renderBlockquote(token: Tokens.Blockquote, key: string): ReactNode {
  const first = token.tokens[0]
  if (first?.type === 'paragraph') {
    const firstPara = narrow<Tokens.Paragraph>(first)
    const lines = firstPara.text.split('\n')
    const calloutMatch = lines[0]?.match(CALLOUT_HEADER_RE)
    if (calloutMatch) {
      const calloutType = calloutMatch[1].toLowerCase()
      const headerLabel =
        calloutMatch[3]?.trim() || calloutType.charAt(0).toUpperCase() + calloutType.slice(1)
      const remainingFirstLines = lines.slice(1).join('\n').trim()
      const restTokens = token.tokens.slice(1)
      return (
        <div
          key={key}
          data-callout-type={calloutType}
          className="my-1 rounded-md border-s-2 border-primary/60 bg-muted/50 px-2.5 py-1.5 text-[12px]"
        >
          <div className="font-semibold text-foreground">
            {renderInline(marked.Lexer.lexInline(headerLabel), `${key}-ct`)}
          </div>
          {remainingFirstLines ? (
            <p className="mt-0.5 break-words text-text-secondary">
              {renderInline(marked.Lexer.lexInline(remainingFirstLines), `${key}-cb`)}
            </p>
          ) : null}
          {restTokens.length > 0 ? (
            <div className="mt-0.5 flex flex-col gap-0.5 text-text-secondary">
              {renderBlocks(restTokens, `${key}-cr`)}
            </div>
          ) : null}
        </div>
      )
    }
  }

  return (
    <blockquote
      key={key}
      className="my-1 border-s-2 border-border ps-2.5 text-text-secondary italic"
    >
      {renderBlocks(token.tokens, `${key}-bq`)}
    </blockquote>
  )
}

function renderTable(token: Tokens.Table, key: string): ReactNode {
  const headerCells: ReactNode[] = []
  for (let col = 0; col < token.header.length; col++) {
    const cell = token.header[col]
    const cellKey = `${key}-h-${col}-${cell.text.slice(0, 16)}`
    headerCells.push(
      <th
        key={cellKey}
        className="border-e border-b border-border px-1.5 py-1 text-start font-semibold last:border-e-0"
      >
        {renderInline(cell.tokens, `${cellKey}-i`)}
      </th>
    )
  }

  const rowLimit = Math.min(token.rows.length, MAX_PREVIEW_TABLE_ROWS)
  const bodyRows: ReactNode[] = []
  for (let rowIdx = 0; rowIdx < rowLimit; rowIdx++) {
    const row = token.rows[rowIdx]
    const cells: ReactNode[] = []
    for (let col = 0; col < row.length; col++) {
      const cell = row[col]
      const cellKey = `${key}-c-${rowIdx}-${col}-${cell.text.slice(0, 16)}`
      cells.push(
        <td key={cellKey} className="border-e border-border px-1.5 py-1 align-top last:border-e-0">
          {renderInline(cell.tokens, `${cellKey}-i`)}
        </td>
      )
    }
    bodyRows.push(
      <tr key={`${key}-r-${rowIdx}`} className="border-b border-border last:border-b-0">
        {cells}
      </tr>
    )
  }
  if (token.rows.length > rowLimit) {
    bodyRows.push(
      <tr key={`${key}-truncated`} data-preview-table-truncated="true">
        <td
          colSpan={Math.max(1, token.header.length)}
          className="px-1.5 py-0.5 text-center text-text-tertiary"
        >
          {'\u2026'}
        </td>
      </tr>
    )
  }

  return (
    <div key={key} className="my-1 overflow-hidden rounded border border-border">
      <table className="w-full border-collapse text-start text-[11px]">
        <thead className="bg-muted/60">
          <tr>{headerCells}</tr>
        </thead>
        <tbody>{bodyRows}</tbody>
      </table>
    </div>
  )
}

function renderBlocks(tokens: Token[], keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = []
  const limit = Math.min(tokens.length, MAX_PREVIEW_BLOCKS)

  for (let i = 0; i < limit; i++) {
    const token = tokens[i]
    const key = `${keyPrefix}-${i}`

    switch (token.type) {
      case 'heading':
        out.push(renderHeading(narrow<Tokens.Heading>(token), key))
        break
      case 'paragraph':
        out.push(
          <p key={key} className="break-words">
            {renderInline(narrow<Tokens.Paragraph>(token).tokens, key)}
          </p>
        )
        break
      case 'text': {
        const t = narrow<Tokens.Text>(token)
        out.push(
          <p key={key} className="break-words">
            {t.tokens && t.tokens.length > 0
              ? renderInline(t.tokens, key)
              : renderTextWithWikiLinks(t.text, key)}
          </p>
        )
        break
      }
      case 'list': {
        const list = narrow<Tokens.List>(token)
        const hasTasks = list.items.some((item) => item.task)
        if (hasTasks) {
          out.push(
            <ul key={key} className="flex flex-col gap-0.5 ps-0.5">
              {list.items.map((item, j) => renderListItem(item, `${key}-${j}`))}
            </ul>
          )
        } else if (list.ordered) {
          out.push(
            <ol
              key={key}
              start={typeof list.start === 'number' ? list.start : undefined}
              className="flex list-decimal flex-col gap-0.5 ps-4"
            >
              {list.items.map((item, j) => renderListItem(item, `${key}-${j}`))}
            </ol>
          )
        } else {
          out.push(
            <ul key={key} className="flex list-disc flex-col gap-0.5 ps-4">
              {list.items.map((item, j) => renderListItem(item, `${key}-${j}`))}
            </ul>
          )
        }
        break
      }
      case 'blockquote':
        out.push(renderBlockquote(narrow<Tokens.Blockquote>(token), key))
        break
      case 'code': {
        const code = narrow<Tokens.Code>(token)
        out.push(
          <pre
            key={key}
            data-language={code.lang || undefined}
            className="my-1 overflow-hidden rounded bg-muted px-2 py-1.5 font-mono text-[11px] leading-snug text-foreground"
          >
            <code className="break-words whitespace-pre-wrap">{code.text}</code>
          </pre>
        )
        break
      }
      case 'table':
        out.push(renderTable(narrow<Tokens.Table>(token), key))
        break
      case 'hr':
        out.push(<hr key={key} className="my-1.5 border-border" />)
        break
      case 'html': {
        const raw = narrow<Tokens.HTML>(token).raw
        if (HTML_COMMENT_ONLY.test(raw)) break
        const trimmed = raw.trim()
        if (trimmed) {
          out.push(
            <p key={key} className="break-words">
              {trimmed}
            </p>
          )
        }
        break
      }
      case 'space':
        break
      default:
        if ('raw' in token && typeof token.raw === 'string' && token.raw.trim()) {
          out.push(
            <p key={key} className="break-words">
              {renderTextWithWikiLinks(token.raw.trim(), key)}
            </p>
          )
        }
    }
  }

  return out
}

/**
 * Parses `markdown` into safe React elements for idle note previews.
 * Never injects raw HTML (`dangerouslySetInnerHTML` is never used).
 */
export function renderCanvasNotePreview(markdown: string): ReactNode[] {
  if (!markdown.trim()) return []
  try {
    const normalized = normalizePreviewMarkdown(markdown)
    if (!normalized.trim()) return []
    const tokens = marked.lexer(normalized, { gfm: true, breaks: true })
    return renderBlocks(tokens, 'cnp')
  } catch (error) {
    log.error('Failed to render canvas note preview', error)
    return [
      <p key="fallback" className="break-words whitespace-pre-wrap">
        {markdown}
      </p>
    ]
  }
}
