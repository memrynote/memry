/**
 * Background text extraction for PDFs and images: filed ones, and the ones in a
 * note's attachments folder, whose text is searchable under that note. An HTML
 * block's file in that folder is read too, as one part of visible text.
 *
 * One loop, one file at a time, one page at a time. A PDF page with a text
 * layer is read from it; a page without one, and every image, goes through OCR.
 * Every page is stored as it finishes, and a job reads only the pages it has no
 * row for, so a restart resumes where it stopped. Each file's job lives in
 * `file_text_jobs`:
 *
 *   (no job) or signature moved -> pending -> done
 *                                          -> failed (unopenable, missing, a link
 *                                             outside the vault, or
 *                                             MAX_CONSECUTIVE_FAILURES pages in a row,
 *                                             or HTML over HTML_TEXT_MAX_BYTES)
 *   failed, or done with unreadable pages,
 *     under another app version or a day old -> pending again (unreadable pages only;
 *                                               never oversized HTML)
 *   OCR pages read without a language chosen
 *     since                                  -> pending again (OCR pages read again,
 *                                               their old text kept until then)
 *   attachment file gone -> job and text deleted
 *
 * This loop is the only writer of `file_text_jobs` and `extracted_text`. Search
 * and embeddings pick the text up from the `note.text-extracted` events it
 * publishes.
 */
import { readdir, stat } from 'fs/promises'
import path from 'path'
import { getExtension, getFileType } from '@memry/shared/file-types'
import type { IndexDb } from '../database/types'
import {
  deleteTextSource,
  finishFileTextJob,
  getFileTextJob,
  hasPartsReadAs,
  listAttachmentJobs,
  listFiledTextFiles,
  listMarkdownNotes,
  nextPendingTextJob,
  normalizeExtractedText,
  OWN_FILE,
  requeueFileTextJob,
  retryFileTextJob,
  saveExtractedPart,
  setFileTextPageCount,
  startFileTextJob,
  storedExtractedParts,
  type PendingTextJob,
  type TextFileKind,
  type TextSourceRef
} from '../database/queries/extracted-text'
import type { ExtractedTextMethod, FileTextJobRow } from '@memry/db-schema/schema/extracted-text'
import { createLogger } from '../lib/logger'
import { normalizeRelativePath, openVaultFile, readVaultFile, resolveVaultFile } from '../lib/paths'
import { readHtmlText } from './html-text'
import type { OcrImageSource } from './ocr-protocol'
import type { PdfDocument } from './pdf-host'

const logger = createLogger('FileText')

/** About 300 DPI for a Letter page, which is what Tesseract is tuned for. */
const OCR_RENDER_MAX_EDGE = 3300
const MAX_CONSECUTIVE_FAILURES = 3
const ERROR_BACKOFF_MS = 5_000
const FILE_SETTLE_MS = 1_000
/** A failure may be a helper that could not start; give the file another go later. */
const RETRY_FAILED_AFTER_MS = 24 * 60 * 60 * 1000
/** Where a note's attachments live: `attachments/<noteId>/` (vault/attachments.ts). */
const ATTACHMENTS_DIR = 'attachments'
/** The HTML block's file types (ALLOWED_HTML_EXTENSIONS in vault/attachments.ts). */
const HTML_EXTENSIONS = new Set(['html', 'htm'])
/**
 * The largest HTML block file parsed for text. The parse runs on the main
 * process and costs over 100x the file in memory, so a larger file is marked
 * unreadable instead. 4x the agent tool's 512K-character cap
 * (HTML_ARTIFACT_MAX_CHARS) so every block an agent can write fits.
 */
export const HTML_TEXT_MAX_BYTES = 2 * 1024 * 1024

export interface FileTextDeps {
  vaultPath: string
  /** A job that failed under another version is read again. */
  appVersion: string
  getDb: () => IndexDb
  recognize: (source: OcrImageSource) => Promise<string>
  /** The Tesseract languages `recognize` reads with now. */
  ocrLanguages: () => readonly string[]
  /** The PDF host reads `absolutePath` by name, in ranges, after the vault check (#3098). */
  openPdf: (absolutePath: string, size: number) => Promise<PdfDocument>
  /** Tear down the OCR process and PDF host so in-flight calls fail now. */
  release: () => void
  textChanged: (noteId: string) => void
}

/** A file to read, and the note its text is searchable under. */
interface TextFile extends TextSourceRef {
  path: string
  fileType: TextFileKind
}

interface PageText {
  method: ExtractedTextMethod
  text: string
}

type FinishJob = (status: 'done' | 'failed', error?: string) => void

/**
 * How a job saves a part. A part read again for a new OCR language keeps its
 * old text when the new read fails. The job then fails with its old languages,
 * so it is read again on the failure retry schedule, not on every comparison.
 */
type SavePart = (part: number, result: PageText) => void

/** OCR text read without one of `languages`. Null is a build that read English only. */
function missesOcrLanguage(readWith: string | null, languages: readonly string[]): boolean {
  const read = (readWith ?? 'eng').split('+')
  return languages.some((language) => !read.includes(language))
}

/** Same bytes, same signature. A rename keeps it, so a moved file is not read again. */
async function fileSignature(
  absolutePath: string
): Promise<{ signature: string; size: number } | null> {
  try {
    const stats = await stat(absolutePath)
    return { signature: `${stats.size}:${Math.trunc(stats.mtimeMs)}`, size: stats.size }
  } catch {
    return null
  }
}

const OUTSIDE_VAULT = { signature: 'outside-vault', size: 0 }

/** Never parsed, and never retried while its bytes stay the same. */
function isOversizedHtml(file: TextFile, size: number): boolean {
  return file.fileType === 'html' && size > HTML_TEXT_MAX_BYTES
}

function attachmentKind(fileName: string): TextFileKind | null {
  const extension = getExtension(fileName)
  if (HTML_EXTENSIONS.has(extension.toLowerCase())) return 'html'
  const type = getFileType(extension)
  return type === 'pdf' || type === 'image' ? type : null
}

/**
 * The flush points of a long PDF: pages 1, 2, 4, 8, ... Search sees a long scan
 * fill in as it is read, and the total re-indexing stays within twice the text.
 */
function isFlushPoint(page: number): boolean {
  return (page & (page - 1)) === 0
}

export class FileTextRunner {
  private readonly changed = new Set<string>()
  private rescanAll = true
  private stopped = false
  private wake: (() => void) | null = null
  private loop: Promise<void> | null = null

  constructor(private readonly deps: FileTextDeps) {}

  start(): void {
    this.loop ??= this.run()
  }

  /**
   * A note was indexed: a filed file that may have new bytes, or a note whose
   * attachments may have changed. Compare its files again.
   */
  noteChanged(noteId: string): void {
    this.changed.add(noteId)
    this.wake?.()
  }

  /** The OCR languages changed. Compare every file again. */
  languagesChanged(): void {
    this.rescanAll = true
    this.wake?.()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.wake?.()
    this.deps.release()
    await this.loop
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.queueChangedFiles()
        const job = nextPendingTextJob(this.deps.getDb())
        if (job) {
          await this.extract(this.fileOf(job), job)
          continue
        }
        if (this.changed.size > 0 || this.stopped) continue
        await this.sleep()
      } catch (error) {
        if (this.stopped) return
        logger.warn('Text extraction pass failed', { error: errorText(error) })
        await this.sleep(ERROR_BACKOFF_MS)
      }
    }
  }

  /** Until `noteChanged` or `stop`, or `ms` when given. */
  private async sleep(ms?: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = ms === undefined ? undefined : setTimeout(resolve, ms)
      this.wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    this.wake = null
  }

  private fileOf(job: {
    noteId: string
    source: string
    notePath: string
    noteFileType: string
  }): TextFile {
    if (job.source === OWN_FILE) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
      return { ...job, path: job.notePath, fileType: job.noteFileType as TextFileKind }
    }
    return {
      noteId: job.noteId,
      source: job.source,
      path: path.join(ATTACHMENTS_DIR, job.noteId, job.source),
      fileType: attachmentKind(job.source) ?? 'image'
    }
  }

  /**
   * PDFs, images and HTML files in the attachments folders of the given notes,
   * or of every note, that the note's body still embeds. A file the note no
   * longer points at stays on disk (only an explicit delete removes it) but is
   * not searchable under the note any more. `unread` lists the notes whose body could not be
   * read: their stored text is left alone.
   */
  private async attachmentFiles(
    ids: readonly string[] | undefined
  ): Promise<{ files: TextFile[]; unread: Set<string> }> {
    const root = path.join(this.deps.vaultPath, ATTACHMENTS_DIR)
    const folders = ids ?? (await readdir(root).catch(() => []))
    const files: TextFile[] = []
    const unread = new Set<string>()
    for (const note of listMarkdownNotes(this.deps.getDb(), folders)) {
      const entries = await readdir(path.join(root, note.id), { withFileTypes: true }).catch(
        () => []
      )
      const candidates = entries.filter(
        (entry) => entry.isFile() && !entry.name.startsWith('.') && attachmentKind(entry.name)
      )
      if (candidates.length === 0) continue
      const body = await readVaultFile(this.deps.vaultPath, note.path).catch((error: unknown) => {
        logger.warn('Could not read a note body to match its attachments', {
          noteId: note.id,
          error: errorText(error)
        })
        return null
      })
      if (body === null) {
        unread.add(note.id)
        continue
      }
      for (const entry of candidates) {
        // Every link shape a note uses for its attachments contains this run
        // (vault/attachment-reference-scan.ts).
        if (!body.includes(`${ATTACHMENTS_DIR}/${note.id}/${entry.name}`)) continue
        files.push({
          noteId: note.id,
          source: entry.name,
          path: path.join(ATTACHMENTS_DIR, note.id, entry.name),
          fileType: attachmentKind(entry.name) ?? 'image'
        })
      }
    }
    return { files, unread }
  }

  /**
   * Take the pending changes and compare their files. A pass that throws hands
   * its notes back, so the next pass compares them again.
   */
  private async queueChangedFiles(): Promise<void> {
    if (!this.rescanAll && this.changed.size === 0) return
    const ids = this.rescanAll ? undefined : [...this.changed]
    this.rescanAll = false
    this.changed.clear()
    try {
      await this.queueFiles(ids)
    } catch (error) {
      if (ids) for (const id of ids) this.changed.add(id)
      else this.rescanAll = true
      throw error
    }
  }

  /**
   * Queue every file of the given notes, or of every note, whose bytes differ
   * from the ones its stored text came from, and forget attachments the note no
   * longer has.
   */
  private async queueFiles(ids: readonly string[] | undefined): Promise<void> {
    const filed: TextFile[] = listFiledTextFiles(this.deps.getDb(), ids).map((file) => ({
      ...file,
      source: OWN_FILE
    }))
    const attachments = await this.attachmentFiles(ids)
    if (this.stopped) return

    const kept = new Set(attachments.files.map((file) => `${file.noteId}/${file.source}`))
    for (const job of listAttachmentJobs(this.deps.getDb(), ids)) {
      if (attachments.unread.has(job.noteId) || kept.has(`${job.noteId}/${job.source}`)) continue
      deleteTextSource(this.deps.getDb(), job)
      this.deps.textChanged(job.noteId)
    }

    for (const file of [...filed, ...attachments.files]) {
      if (this.stopped) return
      const current = await this.currentSignature(file)
      if (!current) continue
      const db = this.deps.getDb()
      const job = getFileTextJob(db, file)
      if (job?.signature === current.signature) {
        if (isOversizedHtml(file, current.size)) continue
        if (this.isDueForRetry(db, job, file)) retryFileTextJob(db, file, this.deps.appVersion)
        else if (this.isMissingOcrLanguage(db, job, file)) requeueFileTextJob(db, file)
        continue
      }
      startFileTextJob(db, file, current.signature, this.deps.appVersion)
      if (job) this.deps.textChanged(file.noteId)
    }
  }

  /**
   * A link outside the vault gets a signature of its own, so text an older
   * build read from it is dropped and `extract` fails the job.
   */
  private async currentSignature(
    file: TextFile
  ): Promise<{ signature: string; size: number } | null> {
    const resolved = await resolveVaultFile(this.deps.vaultPath, file.path)
    if (resolved.kind === 'outside') return OUTSIDE_VAULT
    return resolved.kind === 'inside' ? fileSignature(resolved.path) : null
  }

  /**
   * A failed job, or a finished one with pages it could not read, under
   * another app version or a day after it last ran.
   */
  private isDueForRetry(db: IndexDb, job: FileTextJobRow, file: TextSourceRef): boolean {
    if (job.status === 'pending') return false
    const due =
      job.appVersion !== this.deps.appVersion ||
      Date.now() - Date.parse(job.updatedAt) >= RETRY_FAILED_AFTER_MS
    return due && (job.status === 'failed' || hasPartsReadAs(db, file, 'unreadable'))
  }

  /** A done job with OCR text read before a language was chosen. A failed one waits for its retry. */
  private isMissingOcrLanguage(db: IndexDb, job: FileTextJobRow, file: TextSourceRef): boolean {
    return (
      job.status === 'done' &&
      missesOcrLanguage(job.ocrLanguages, this.deps.ocrLanguages()) &&
      hasPartsReadAs(db, file, 'ocr')
    )
  }

  private async extract(
    file: TextFile,
    job: Pick<PendingTextJob, 'signature' | 'ocrLanguages'>
  ): Promise<void> {
    const { signature } = job
    const db = this.deps.getDb()
    const languages = this.deps.ocrLanguages()
    const readAgain = missesOcrLanguage(job.ocrLanguages, languages)
      ? storedExtractedParts(db, file, 'ocr')
      : new Set<number>()
    let keptOldText = false
    const save: SavePart = (part, result) => {
      if (result.method === 'unreadable' && readAgain.has(part)) keptOldText = true
      else saveExtractedPart(db, file, part, result.method, result.text)
    }
    const finish: FinishJob = (status, error) =>
      finishFileTextJob(
        db,
        file,
        keptOldText
          ? {
              status: 'failed',
              error: error ?? 'OCR text could not be read again with the new languages',
              ocrLanguages: job.ocrLanguages
            }
          : { status, error, ocrLanguages: languages.join('+') }
      )
    const resolved = await resolveVaultFile(this.deps.vaultPath, file.path)
    if (resolved.kind === 'outside') {
      finish('failed', `${normalizeRelativePath(file.path)} points outside the vault`)
      return
    }
    const current = resolved.kind === 'inside' ? await fileSignature(resolved.path) : null
    if (resolved.kind === 'missing' || !current) {
      finish('failed', 'File not found')
      return
    }
    const absolutePath = resolved.path
    if (current.signature !== signature) {
      this.changed.add(file.noteId)
      // Still being written, most likely: let the copy settle before reading.
      await this.sleep(FILE_SETTLE_MS)
      return
    }
    logger.debug('Reading text', {
      noteId: file.noteId,
      attachment: file.source !== OWN_FILE,
      fileType: file.fileType
    })

    if (file.fileType === 'html') {
      if (isOversizedHtml(file, current.size)) {
        setFileTextPageCount(db, file, 1)
        saveExtractedPart(db, file, 1, 'unreadable', '')
        finish('failed', `Too large to read (${current.size} bytes, limit ${HTML_TEXT_MAX_BYTES})`)
        this.deps.textChanged(file.noteId)
        return
      }
      const result = await this.readTwice(async () => {
        const bytes = await readVaultBytes(this.deps.vaultPath, file.path)
        // Grown since the size check: never parse it.
        if (bytes.byteLength > HTML_TEXT_MAX_BYTES) throw new Error('HTML file grew past the cap')
        return { method: 'html', text: await readHtmlText(bytes.toString('utf8')) }
      })
      if (!this.owns(file, signature)) return
      setFileTextPageCount(db, file, 1)
      saveExtractedPart(db, file, 1, result.method, result.text)
      finish(result.method === 'unreadable' ? 'failed' : 'done')
      this.deps.textChanged(file.noteId)
      return
    }

    if (file.fileType === 'image') {
      const result = await this.readTwice(async () =>
        this.ocr({ data: await readVaultBytes(this.deps.vaultPath, file.path) })
      )
      if (!this.owns(file, signature)) return
      setFileTextPageCount(db, file, 1)
      save(1, result)
      finish(result.method === 'unreadable' ? 'failed' : 'done')
      this.deps.textChanged(file.noteId)
      return
    }

    await this.extractPdf(file, signature, absolutePath, current.size, { finish, save, readAgain })
  }

  private async extractPdf(
    file: TextFile,
    signature: string,
    absolutePath: string,
    size: number,
    { finish, save, readAgain }: { finish: FinishJob; save: SavePart; readAgain: Set<number> }
  ): Promise<void> {
    const db = this.deps.getDb()
    let pdf: PdfDocument
    try {
      pdf = await this.deps.openPdf(absolutePath, size)
    } catch (error) {
      if (this.stopped || !this.owns(file, signature)) return
      logger.warn('Could not open PDF for text extraction', {
        noteId: file.noteId,
        error: errorText(error)
      })
      finish('failed', errorText(error))
      return
    }

    try {
      setFileTextPageCount(db, file, pdf.pageCount)
      const stored = storedExtractedParts(db, file)
      let failuresInARow = 0
      for (let page = 1; page <= pdf.pageCount; page++) {
        // A skipped stored page splits the run: only adjacent pages count in a row.
        if (stored.has(page) && !readAgain.has(page)) {
          failuresInARow = 0
          continue
        }
        if (this.stopped || (await this.rewrittenSince(file, signature, absolutePath))) return
        const result = await this.readTwice(
          () => this.readPdfPage(pdf, page),
          async () => {
            await pdf.close()
            pdf = await this.deps.openPdf(absolutePath, size)
          }
        )
        if (!this.owns(file, signature)) return
        save(page, result)

        failuresInARow = result.method === 'unreadable' ? failuresInARow + 1 : 0
        if (failuresInARow >= MAX_CONSECUTIVE_FAILURES) {
          finish('failed', `Pages up to ${page} could not be read`)
          this.deps.textChanged(file.noteId)
          return
        }
        if (isFlushPoint(page)) this.deps.textChanged(file.noteId)
      }
      finish('done')
      this.deps.textChanged(file.noteId)
    } finally {
      await pdf.close().catch(() => {})
    }
  }

  /**
   * Checked between pages only once the note was flagged, which for an
   * attachment is every edit of its note: only new bytes stop the read.
   */
  private async rewrittenSince(
    file: TextFile,
    signature: string,
    absolutePath: string
  ): Promise<boolean> {
    if (!this.changed.has(file.noteId)) return false
    return (await fileSignature(absolutePath))?.signature !== signature
  }

  private async readPdfPage(pdf: PdfDocument, page: number): Promise<PageText> {
    const layer = normalizeExtractedText(await pdf.pageText(page))
    if (layer) return { method: 'pdf-text', text: layer }
    const rendered = await pdf.renderPage(page, OCR_RENDER_MAX_EDGE)
    return this.ocr({ data: rendered.png })
  }

  private async ocr(source: OcrImageSource): Promise<PageText> {
    return { method: 'ocr', text: normalizeExtractedText(await this.deps.recognize(source)) }
  }

  /**
   * One retry, because the usual failure is a crashed or timed-out helper that
   * the second call starts fresh. A stop is not a failure: the page is left
   * unstored so the next run reads it.
   */
  private async readTwice(
    read: () => Promise<PageText>,
    beforeRetry?: () => Promise<void>
  ): Promise<PageText> {
    try {
      return await read()
    } catch (error) {
      if (this.stopped) throw error
    }
    try {
      await beforeRetry?.()
      return await read()
    } catch (error) {
      if (this.stopped) throw error
      logger.warn('Text extraction gave up on a page', { error: errorText(error) })
      return { method: 'unreadable', text: '' }
    }
  }

  /**
   * The job still exists with the bytes it started from. False after a stop,
   * after the index was rebuilt under us, or once the file changed.
   */
  private owns(file: TextSourceRef, signature: string): boolean {
    if (this.stopped) return false
    return getFileTextJob(this.deps.getDb(), file)?.signature === signature
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A vault file's bytes read through the opened file; a missing or outside file throws. */
async function readVaultBytes(vaultPath: string, relativePath: string): Promise<Buffer> {
  const handle = await openVaultFile(vaultPath, relativePath)
  if (handle === null) throw new Error('File not found')
  try {
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}
