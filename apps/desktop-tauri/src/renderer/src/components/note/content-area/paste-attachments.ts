/**
 * Attachments in blocks copied from one note and pasted into another (#7195).
 *
 * A copied image, file, PDF, audio or video block carries its `url` prop as
 * the source note wrote it, relative to that note
 * (`../attachments/<noteId>/k3f9x2-photo.png`). Pasted unchanged, it resolves
 * against the receiving note and names nothing: a broken image, and from
 * another vault a file that was never brought along.
 *
 * Copying blocks puts the source on the clipboard as {@link
 * ATTACHMENT_SOURCE_MIME}. A paste of `blocknote/html` that carries it, into
 * another note, sends each attachment ref to the host
 * (`notes_adopt_pasted_attachment`), which rewrites it relative to the
 * receiving note or copies the file over from the other vault. A block
 * whose file cannot be brought over is left out of the paste, with a toast, as
 * a failed upload is.
 *
 * @module note/content-area/paste-attachments
 */

import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  commands,
  type PastedAdoption,
  type PastedAttachmentSource
} from '../../../../../generated/bindings'
import { createLogger } from '@/lib/logger'

const log = createLogger('PasteAttachments')

/**
 * The clipboard flavour holding the copied blocks' {@link PastedAttachmentSource}
 * as JSON. Builds on either side of a version skew, the Electron app included,
 * share a clipboard: a build that predates it ignores it, and a paste without
 * it keeps the refs as copied.
 */
export const ATTACHMENT_SOURCE_MIME = 'memry/attachment-source'

/** The flavour's JSON, as the Electron app's `PastedAttachmentSourceSchema` reads it. */
const PastedAttachmentSourceSchema = z.object({
  vaultPath: z.string().min(1),
  notePath: z.string().min(1),
  noteId: z.string().min(1)
})

const ATTACHMENT_BLOCKS = ['image', 'video', 'audio', 'file']
  .map((type) => `[data-content-type="${type}"][data-url]`)
  .join(',')

const HAS_SCHEME = /^[a-zA-Z][a-zA-Z\d+\-.]*:/

/** A vault ref: note-relative, or a legacy absolute `memry-file://` URL. Not http(s) or data. */
function isVaultRef(url: string): boolean {
  if (/^memry-file:/i.test(url)) return true
  return Boolean(url) && !HAS_SCHEME.test(url) && !url.startsWith('/') && !url.startsWith('\\')
}

type SourceOf = () => PastedAttachmentSource | null

const sources = new WeakMap<WeakKey, SourceOf>()

/** Name the note and vault `editor`'s blocks are copied from. */
export function registerAttachmentSource(editor: WeakKey, sourceOf: SourceOf): () => void {
  sources.set(editor, sourceOf)
  return () => {
    if (sources.get(editor) === sourceOf) sources.delete(editor)
  }
}

/** The note and vault `editor`'s blocks are copied from, when it has registered one. */
export function attachmentSourceOf(editor: WeakKey): PastedAttachmentSource | null {
  return sources.get(editor)?.() ?? null
}

/** Add the copied blocks' source to a clipboard they were just copied onto. */
export function writeAttachmentSource(
  clipboard: Pick<DataTransfer, 'setData'>,
  source: PastedAttachmentSource | null
): void {
  if (source) clipboard.setData(ATTACHMENT_SOURCE_MIME, JSON.stringify(source))
}

function parseFragment(html: string): HTMLTemplateElement {
  // A template's content is inert: no image in it starts loading.
  const template = document.createElement('template')
  template.innerHTML = html
  return template
}

function vaultRefBlocks(fragment: DocumentFragment): Element[] {
  return [...fragment.querySelectorAll(ATTACHMENT_BLOCKS)].filter((element) =>
    isVaultRef(element.getAttribute('data-url') ?? '')
  )
}

/**
 * The source of a `blocknote/html` paste into `noteId` whose attachment refs
 * have to be rewritten first. Null when the paste can land as copied: no
 * source on the clipboard, a paste back into the same note, or no attachment.
 */
export function attachmentPasteSource(
  clipboard: DataTransfer | null | undefined,
  html: string,
  noteId: string | undefined
): PastedAttachmentSource | null {
  const raw = clipboard?.getData(ATTACHMENT_SOURCE_MIME)
  if (!raw || !noteId) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (error) {
    log.warn('Ignored an unreadable attachment source on the clipboard', { error })
    return null
  }
  const parsed = PastedAttachmentSourceSchema.safeParse(json)
  if (!parsed.success) {
    log.warn('Ignored an attachment source of the wrong shape on the clipboard')
    return null
  }
  if (parsed.data.noteId === noteId) return null
  return vaultRefBlocks(parseFragment(html).content).length > 0 ? parsed.data : null
}

/**
 * Take a block out of pasted clipboard HTML. ProseMirror reads how open the
 * copied slice is off the first top-level element, so that marker moves to the
 * next one.
 */
function removeBlock(element: Element): void {
  const outer = element.closest('[data-node-type="blockOuter"]') ?? element
  const slice = outer.getAttribute('data-pm-slice')
  const next = outer.nextElementSibling
  if (slice && next && !next.hasAttribute('data-pm-slice'))
    next.setAttribute('data-pm-slice', slice)
  outer.remove()
}

/**
 * `html` with every attachment ref rewritten for `noteId`, and the blocks
 * whose file could not be brought over left out. Null when nothing is left.
 */
export async function adoptPastedAttachments(
  html: string,
  source: PastedAttachmentSource,
  noteId: string
): Promise<string | null> {
  const template = parseFragment(html)
  const blocks = vaultRefBlocks(template.content)
  // A file pasted twice in one go is copied once.
  const outcomes = new Map<string, Promise<PastedAdoption>>()
  for (const block of blocks) {
    const ref = block.getAttribute('data-url') ?? ''
    if (outcomes.has(ref)) continue
    outcomes.set(
      ref,
      commands.notesAdoptPastedAttachment(noteId, ref, source).catch((error: unknown) => {
        log.error('Adopting a pasted attachment failed', { noteId, error })
        return { status: 'failed', reason: 'failed' }
      })
    )
  }

  const failures = new Set<'source-missing' | 'failed'>()
  for (const block of blocks) {
    const outcome = await outcomes.get(block.getAttribute('data-url') ?? '')
    if (outcome?.status === 'adopted') {
      block.setAttribute('data-url', outcome.ref)
    } else {
      failures.add(outcome?.reason ?? 'failed')
      removeBlock(block)
    }
  }

  const t = getI18n().getFixedT(null, 'notes')
  if (failures.has('source-missing')) toast.error(t('editor.paste.attachmentMissing'))
  if (failures.has('failed')) toast.error(t('editor.paste.attachmentFailed'))
  return template.content.childElementCount > 0 ? template.innerHTML : null
}
