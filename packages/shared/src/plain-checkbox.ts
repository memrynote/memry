/**
 * A checkbox that stays a checkbox.
 *
 * A note's `- [ ] Buy milk` line becomes a task as soon as the editor sees it
 * (see `task-block.ts`), which is what most checkboxes are for. Some are not: a
 * packing list, a checklist inside a meeting note. Those are marked "plain",
 * and a plain checkbox is never converted.
 *
 * In the editor the mark is the `checkListItem` block's `plain` prop. In the
 * vault file it is a trailing marker on the line:
 *
 *     - [ ] Passport {check}
 *
 * The same end-of-line slot `{task:<id>}` uses, so the file keeps saying what
 * the line is when the document is rebuilt from it (an edit made outside the
 * app, a fresh device). An older Memry ignores the prop in a synced document and
 * reads the marker as text in a file; either way it converts the line, as it
 * did every checkbox. Nothing is lost, the line just becomes a task.
 *
 * Pure and dependency-free: the renderer and the main process both call this,
 * on the way in (`normalizePlainCheckboxes`, after markdown is parsed) and on
 * the way out (`withPlainCheckboxMarkers`, before blocks are serialized), so
 * the two can never write the marker differently.
 */

export const PLAIN_CHECKBOX_MARKER = '{check}'
export const CANCELED_CHECKBOX_MARKER = '{canceled}'

interface PlainCheckboxInline {
  type?: string
  text?: string
  styles?: Record<string, unknown>
}

/** A block whose children are of its own kind, so the walk rebuilds the caller's own type. */
type PlainCheckboxTreeBlock<T> = Omit<PlainCheckboxBlock, 'children'> & { children?: T[] }

export interface PlainCheckboxBlock {
  type?: string
  props?: Record<string, unknown>
  content?: unknown
  children?: PlainCheckboxBlock[]
}

function isPlainText(item: unknown): item is PlainCheckboxInline & { text: string } {
  if (!item || typeof item !== 'object') return false
  const inline = item as PlainCheckboxInline
  return inline.type === 'text' && typeof inline.text === 'string'
}

/**
 * Strips any trailing `{check}` / `{canceled}` markers from the last plain text
 * run, in either order, or returns null when neither marker is present. Only
 * the last run is read: markers are written as unstyled runs, and a marker the
 * user typed inside bold or a link is their text, not ours.
 */
function stripMarkers(
  content: unknown
): { content: unknown[]; plain: boolean; canceled: boolean } | null {
  if (!Array.isArray(content) || content.length === 0) return null
  const last = content[content.length - 1]
  if (!isPlainText(last)) return null

  let rest = last.text.trimEnd()
  let plain = false
  let canceled = false

  while (true) {
    if (!canceled && rest.endsWith(CANCELED_CHECKBOX_MARKER)) {
      canceled = true
      rest = rest.slice(0, -CANCELED_CHECKBOX_MARKER.length).trimEnd()
      continue
    }
    if (!plain && rest.endsWith(PLAIN_CHECKBOX_MARKER)) {
      plain = true
      rest = rest.slice(0, -PLAIN_CHECKBOX_MARKER.length).trimEnd()
      continue
    }
    break
  }

  if (!plain && !canceled) return null

  const head = content.slice(0, -1)
  const stripped = rest ? [...head, { ...last, text: rest }] : head
  return { content: stripped, plain, canceled }
}

/** True when a plain checkbox's line text ends with `{check}` (optionally followed by `{canceled}`). */
export function hasPlainCheckboxMarker(text: string): boolean {
  const trimmed = text.trimEnd()
  const withoutCanceled = trimmed.endsWith(CANCELED_CHECKBOX_MARKER)
    ? trimmed.slice(0, -CANCELED_CHECKBOX_MARKER.length).trimEnd()
    : trimmed
  return withoutCanceled.endsWith(PLAIN_CHECKBOX_MARKER)
}

/** True when a checkbox's line text ends with `{canceled}` (optionally followed by `{check}`). */
export function hasCanceledCheckboxMarker(text: string): boolean {
  const trimmed = text.trimEnd()
  const withoutPlain = trimmed.endsWith(PLAIN_CHECKBOX_MARKER)
    ? trimmed.slice(0, -PLAIN_CHECKBOX_MARKER.length).trimEnd()
    : trimmed
  return withoutPlain.endsWith(CANCELED_CHECKBOX_MARKER)
}

/**
 * Parse side: every `checkListItem` whose line ends with `{check}` and/or
 * `{canceled}` loses the markers from its text and gains `plain: true` and/or
 * `canceled: true`. Walks every depth.
 */
export function normalizePlainCheckboxes<T extends PlainCheckboxTreeBlock<T>>(
  blocks: T[]
): { blocks: T[]; didChange: boolean } {
  let didChange = false

  const walk = (list: T[]): T[] => {
    let listChanged = false
    const next = list.map((block) => {
      let out = block
      if (block.type === 'checkListItem') {
        const stripped = stripMarkers(block.content)
        if (stripped) {
          out = {
            ...out,
            content: stripped.content,
            props: {
              ...block.props,
              ...(stripped.plain ? { plain: true } : {}),
              ...(stripped.canceled ? { canceled: true } : {})
            }
          }
        }
      }
      if (block.children?.length) {
        const children = walk(block.children)
        if (children !== block.children) out = { ...out, children }
      }
      if (out !== block) listChanged = true
      return out
    })
    if (!listChanged) return list
    didChange = true
    return next
  }

  const next = walk(blocks)
  return { blocks: didChange ? next : blocks, didChange }
}

/**
 * Serialize side: a copy of `blocks` where every plain and/or canceled
 * `checkListItem` carries its trailing markers as a last, unstyled run
 * (`- [ ] Passport {check}`, `- [ ] Old errand {canceled}`, or
 * `- [ ] Passport {check} {canceled}`). Blocks without either come back as they
 * were.
 */
export function withPlainCheckboxMarkers<T extends PlainCheckboxTreeBlock<T>>(blocks: T[]): T[] {
  let changed = false
  const next = blocks.map((block) => {
    let out = block
    if (
      block.type === 'checkListItem' &&
      (block.props?.plain === true || block.props?.canceled === true)
    ) {
      const content = Array.isArray(block.content) ? block.content : []
      const tokens: string[] = []
      if (block.props?.plain === true) tokens.push(PLAIN_CHECKBOX_MARKER)
      if (block.props?.canceled === true) tokens.push(CANCELED_CHECKBOX_MARKER)
      const suffix = tokens.join(' ')
      const marker = content.length > 0 ? ` ${suffix}` : suffix
      out = { ...out, content: [...content, { type: 'text', text: marker, styles: {} }] }
    }
    if (block.children?.length) {
      const children = withPlainCheckboxMarkers(block.children)
      if (children !== block.children) out = { ...out, children }
    }
    if (out !== block) changed = true
    return out
  })
  return changed ? next : blocks
}
