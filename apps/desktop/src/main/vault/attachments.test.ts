/**
 * Tests for attachments.ts
 * Tests attachment operations for note file attachments.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import {
  getFileExtension,
  isAllowedFileType,
  getFileType,
  getMimeType,
  validateFileSize,
  formatFileSize,
  getNoteAttachmentsDir,
  getAttachmentPath,
  getAbsoluteAttachmentUrl,
  getAttachmentRef,
  generateUniqueFilename,
  saveAttachment,
  deleteAttachment,
  deleteNoteAttachments,
  listNoteAttachments,
  attachmentExists,
  MAX_FILE_SIZE,
  ALLOWED_IMAGE_EXTENSIONS,
  ALLOWED_FILE_EXTENSIONS,
  AttachmentError
} from './attachments'

// ============================================================================
// Test Helpers
// ============================================================================

interface TestDir {
  path: string
  cleanup: () => void
}

function createTempVault(prefix = 'attachments-test-'): TestDir {
  const tempPath = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  // Create attachments folder
  fs.mkdirSync(path.join(tempPath, 'attachments'), { recursive: true })
  return {
    path: tempPath,
    cleanup: () => {
      try {
        fs.rmSync(tempPath, { recursive: true, force: true })
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

// ============================================================================
// Mock Setup
// ============================================================================

// Store the mock vault path
let mockVaultPath = '/mock/vault'

// Mock the vault/index module
vi.mock('./status', async () => await import('./index'))
vi.mock('./index', () => ({
  getStatus: vi.fn(() => ({ path: mockVaultPath, isOpen: true }))
}))

/**
 * Who references an attachment is a vault-wide question answered by reading
 * every note — covered on its own in `attachment-reference-scan.test.ts`. Here
 * it is a seam, so the delete guard can be exercised in both directions without
 * standing up an index database.
 */
const referenceScan = vi.hoisted(() => ({
  findNotesReferencingAttachment: vi.fn((_target: { ownerNoteId: string; filename: string }) => ({
    referencedBy: [] as string[],
    complete: true
  }))
}))

vi.mock('./attachment-reference-scan', () => referenceScan)

// ============================================================================
// Pure Function Tests - Path Utilities (T391)
// ============================================================================

describe('getNoteAttachmentsDir', () => {
  it('T391: returns attachments/noteId path', () => {
    const result = getNoteAttachmentsDir('/vault', 'note123')

    expect(result).toBe(path.join('/vault', 'attachments', 'note123'))
  })
})

describe('getAttachmentPath', () => {
  it('T391: returns full attachment path', () => {
    const result = getAttachmentPath('/vault', 'note123', 'image.png')

    expect(result).toBe(path.join('/vault', 'attachments', 'note123', 'image.png'))
  })
})

describe('getAbsoluteAttachmentUrl', () => {
  it('T396: returns memry-file:// URL', () => {
    const result = getAbsoluteAttachmentUrl('/vault', 'note123', 'image.png')

    expect(result).toContain('memry-file://')
    expect(result).toContain('note123')
    expect(result).toContain('image.png')
  })
})

// ============================================================================
// Pure Function Tests - File Validation (T395)
// ============================================================================

describe('getFileExtension', () => {
  it('T395: extracts extension without dot', () => {
    expect(getFileExtension('file.png')).toBe('png')
    expect(getFileExtension('file.PNG')).toBe('png')
    expect(getFileExtension('file.tar.gz')).toBe('gz')
  })

  it('T395: returns empty string for no extension', () => {
    expect(getFileExtension('noext')).toBe('')
  })
})

describe('isAllowedFileType', () => {
  it('T395: returns true for allowed image extensions', () => {
    for (const ext of ALLOWED_IMAGE_EXTENSIONS) {
      expect(isAllowedFileType(`file.${ext}`)).toBe(true)
    }
  })

  it('T395: returns true for allowed document extensions', () => {
    for (const ext of ALLOWED_FILE_EXTENSIONS) {
      expect(isAllowedFileType(`file.${ext}`)).toBe(true)
    }
  })

  it('#2190: returns true for playable video containers', () => {
    expect(isAllowedFileType('clip.mp4')).toBe(true)
    expect(isAllowedFileType('clip.webm')).toBe(true)
    expect(isAllowedFileType('clip.MOV')).toBe(true)
  })

  it('#1872: returns true for html documents', () => {
    expect(isAllowedFileType('report.html')).toBe(true)
    expect(isAllowedFileType('report.HTM')).toBe(true)
    expect(isAllowedFileType('report.xhtml')).toBe(false)
  })

  it('#2190: rejects video containers Chromium cannot play', () => {
    expect(isAllowedFileType('clip.avi')).toBe(false)
    expect(isAllowedFileType('clip.mkv')).toBe(false)
    expect(isAllowedFileType('clip.wmv')).toBe(false)
  })

  it('T395: returns false for disallowed extensions', () => {
    expect(isAllowedFileType('file.exe')).toBe(false)
    expect(isAllowedFileType('file.sh')).toBe(false)
    expect(isAllowedFileType('file.js')).toBe(false)
  })
})

describe('getFileType', () => {
  it('T395: returns "image" for image extensions', () => {
    expect(getFileType('photo.png')).toBe('image')
    expect(getFileType('photo.jpg')).toBe('image')
    expect(getFileType('photo.gif')).toBe('image')
    expect(getFileType('photo.webp')).toBe('image')
    expect(getFileType('photo.svg')).toBe('image')
  })

  it('T395: returns "file" for non-image extensions', () => {
    // Video stays in the `file` category: older clients read the same two
    // values, so a video block degrades to a file reference rather than an
    // unknown type (#2190).
    expect(getFileType('clip.mp4')).toBe('file')
    expect(getFileType('doc.pdf')).toBe('file')
    expect(getFileType('doc.docx')).toBe('file')
    expect(getFileType('doc.txt')).toBe('file')
  })
})

describe('getMimeType', () => {
  it('T395: returns correct MIME type for images', () => {
    expect(getMimeType('file.png')).toBe('image/png')
    expect(getMimeType('file.jpg')).toBe('image/jpeg')
    expect(getMimeType('file.gif')).toBe('image/gif')
    expect(getMimeType('file.svg')).toBe('image/svg+xml')
  })

  it('T395: returns correct MIME type for documents', () => {
    expect(getMimeType('file.pdf')).toBe('application/pdf')
    expect(getMimeType('file.txt')).toBe('text/plain')
    expect(getMimeType('file.md')).toBe('text/markdown')
  })

  it('#1872: returns text/html for html documents', () => {
    expect(getMimeType('report.html')).toBe('text/html')
    expect(getMimeType('report.htm')).toBe('text/html')
  })

  it('#2190: returns correct MIME type for videos', () => {
    expect(getMimeType('clip.mp4')).toBe('video/mp4')
    expect(getMimeType('clip.webm')).toBe('video/webm')
    expect(getMimeType('clip.mov')).toBe('video/quicktime')
  })

  it('T395: returns octet-stream for unknown types', () => {
    expect(getMimeType('file.unknown')).toBe('application/octet-stream')
  })
})

describe('validateFileSize', () => {
  it('caps vault attachments at 100MB', () => {
    // Pinned, not derived: the number is a product decision (a large PDF may be
    // attached as a local-only file), so a silent drift back toward the sync
    // limits should fail here.
    expect(MAX_FILE_SIZE).toBe(100 * 1024 * 1024)
  })

  it('T395: does not throw for valid size', () => {
    expect(() => validateFileSize(1024)).not.toThrow()
    expect(() => validateFileSize(MAX_FILE_SIZE)).not.toThrow()
  })

  it('T395: throws AttachmentError for oversized file', () => {
    expect(() => validateFileSize(MAX_FILE_SIZE + 1)).toThrow(AttachmentError)
  })
})

describe('formatFileSize', () => {
  it('T395: formats bytes correctly', () => {
    expect(formatFileSize(500)).toBe('500 B')
    expect(formatFileSize(1024)).toBe('1.0 KB')
    expect(formatFileSize(1024 * 1024)).toBe('1.0 MB')
    expect(formatFileSize(5.5 * 1024 * 1024)).toBe('5.5 MB')
  })
})

// ============================================================================
// generateUniqueFilename Tests (T392)
// ============================================================================

describe('getAttachmentRef', () => {
  it('returns a note-relative ref when the note path is known', () => {
    expect(getAttachmentRef('/vault', 'note123', 'x.png', 'notes/Meeting.md')).toBe(
      '../attachments/note123/x.png'
    )
  })

  it('returns an absolute URL when it is not', () => {
    expect(getAttachmentRef('/vault', 'note123', 'x.png', undefined)).toBe(
      getAbsoluteAttachmentUrl('/vault', 'note123', 'x.png')
    )
  })
})

describe('generateUniqueFilename', () => {
  it('T392: generates unique filename with prefix', () => {
    const result = generateUniqueFilename('my-image.png')

    expect(result).toMatch(/^[a-z0-9]{6}-my-image\.png$/)
  })

  it('T392: preserves file extension', () => {
    const pngResult = generateUniqueFilename('file.png')
    const pdfResult = generateUniqueFilename('file.pdf')

    expect(pngResult).toContain('.png')
    expect(pdfResult).toContain('.pdf')
  })

  it('T392: handles filename with special characters', () => {
    // sanitizeFilename collapses whitespace but doesn't remove all of it
    const result = generateUniqueFilename('file<name>.png')

    // Invalid chars like < and > should be removed
    expect(result).not.toContain('<')
    expect(result).not.toContain('>')
  })

  it('replaces spaces and parens so the attachment URL stays markdown-safe', () => {
    // `![](a b.png)` / `![](a(1).png)` are invalid markdown image links — a space
    // or paren in the URL makes the editor render the raw text instead of the
    // image. Keep the on-disk filename (and thus the URL) free of both.
    const result = generateUniqueFilename('Pasted Graphic (1).png')

    expect(result).toMatch(/^[a-z0-9]{6}-[^\s()]+\.png$/)
    expect(result).not.toContain(' ')
    expect(result).not.toContain('(')
    expect(result).not.toContain(')')
  })

  it('drops a dash the byte cap leaves at the end', () => {
    const result = generateUniqueFilename(`${'a'.repeat(149)} 領.png`)

    expect(result).toMatch(new RegExp(`^[a-z0-9]{6}-a{149}\\.png$`))
  })

  it('T392: generates different prefixes each time', () => {
    const result1 = generateUniqueFilename('file.png')
    const result2 = generateUniqueFilename('file.png')

    expect(result1).not.toBe(result2)
  })
})

// ============================================================================
// Attachment Operations Tests (T393-T394)
// ============================================================================

describe('attachment operations', () => {
  let tempVault: TestDir
  let mockGetStatus: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    tempVault = createTempVault()
    mockVaultPath = tempVault.path

    // Get the mock functions and update their return values
    const indexModule = await import('./index')
    mockGetStatus = indexModule.getStatus as ReturnType<typeof vi.fn>
    mockGetStatus.mockReturnValue({ path: tempVault.path, isOpen: true })

    referenceScan.findNotesReferencingAttachment.mockReset()
    referenceScan.findNotesReferencingAttachment.mockReturnValue({
      referencedBy: [],
      complete: true
    })
  })

  afterEach(() => {
    tempVault.cleanup()
  })

  describe('saveAttachment', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'

    it.each([
      ['CJK', '領'.repeat(100), /^領+$/],
      ['ZWJ family emoji', family.repeat(20), new RegExp(`^(?:${family})+$`, 'u')]
    ])('fits a long %s name in the 255-byte file name limit', async (_label, base, whole) => {
      const result = await saveAttachment('note123', Buffer.from('data'), `${base}.png`)

      expect(result.success).toBe(true)
      const stored = path.basename(result.diskPath!)
      expect(Buffer.byteLength(stored, 'utf8')).toBeLessThanOrEqual(255)
      expect(fs.existsSync(result.diskPath!)).toBe(true)
      // Whole characters only: the cut never leaves half a grapheme behind.
      const storedBase = stored.slice(7, -'.png'.length)
      expect(Buffer.byteLength(storedBase, 'utf8')).toBeLessThanOrEqual(150)
      expect(storedBase).toMatch(whole)
    })

    it('T393: saves attachment to note folder', async () => {
      const data = Buffer.from('test image data')

      const result = await saveAttachment('note123', data, 'test.png')

      expect(result.success).toBe(true)
      expect(result.name).toBe('test.png')
      expect(result.size).toBe(data.length)
      expect(result.mimeType).toBe('image/png')
      expect(result.type).toBe('image')
    })

    it('stores the file under the exact name when the caller names it', async () => {
      const result = await saveAttachment('note123', Buffer.from('data'), 'rw-0123abcd.png', {
        exactFilename: true
      })

      expect(result.success).toBe(true)
      expect(
        fs.existsSync(path.join(tempVault.path, 'attachments', 'note123', 'rw-0123abcd.png'))
      ).toBe(true)
    })

    it('refuses an exact filename that is not a plain file name', async () => {
      const result = await saveAttachment('note123', Buffer.from('data'), '../escape.png', {
        exactFilename: true
      })

      expect(result.success).toBe(false)
    })

    it('T393: creates note attachments folder', async () => {
      const data = Buffer.from('data')

      await saveAttachment('newnote', data, 'file.txt')

      const folderPath = path.join(tempVault.path, 'attachments', 'newnote')
      expect(fs.existsSync(folderPath)).toBe(true)
    })

    it('T393: returns error for disallowed file type', async () => {
      const data = Buffer.from('data')

      const result = await saveAttachment('note123', data, 'script.exe')

      expect(result.success).toBe(false)
      expect(result.error).toContain('not allowed')
    })

    it('T393: returns error for oversized file', async () => {
      const data = Buffer.alloc(MAX_FILE_SIZE + 1)

      const result = await saveAttachment('note123', data, 'large.png')

      expect(result.success).toBe(false)
      expect(result.error).toContain('too large')
    })

    // #5606: a Windows paste can hand over `image.png` with no bytes. Written,
    // it embedded as a broken image and was offered for upload forever.
    it('refuses an empty file with a reason the user can act on, and writes nothing', async () => {
      const result = await saveAttachment('note123', Buffer.alloc(0), 'image.png')

      expect(result.success).toBe(false)
      expect(result.error).toContain('is empty')
      expect(fs.existsSync(path.join(tempVault.path, 'attachments', 'note123'))).toBe(false)
    })

    it('references the attachment relative to the note that owns it', async () => {
      // The whole point of #1488: an absolute URL carries this machine's vault
      // path, so the same note on a second device resolves it to nothing.
      const result = await saveAttachment('note123', Buffer.from('data'), 'plan.pdf', {
        notePath: 'notes/Meeting.md'
      })

      expect(result.success).toBe(true)
      expect(result.path).toMatch(/^\.\.\/attachments\/note123\/[a-z0-9]{6}-plan\.pdf$/)
      expect(result.path).not.toContain('memry-file://')
      expect(result.path).not.toContain(tempVault.path)
    })

    it('also reports where the bytes landed, so sync can upload them', async () => {
      // The note-relative ref is not reversible into a disk path, and sync
      // needs one to read the file. Deriving it from `path` is what broke:
      // every attachment written from the editor threw on the way to the
      // upload queue and stayed on the single device that made it.
      const result = await saveAttachment('note123', Buffer.from('data'), 'plan.pdf', {
        notePath: 'notes/Meeting.md'
      })

      expect(result.diskPath).toBeDefined()
      expect(path.isAbsolute(result.diskPath as string)).toBe(true)
      expect(fs.existsSync(result.diskPath as string)).toBe(true)
      expect(path.dirname(result.diskPath as string)).toBe(
        path.join(tempVault.path, 'attachments', 'note123')
      )
    })

    it('climbs once per folder between the note and the attachments tree', async () => {
      const result = await saveAttachment('note123', Buffer.from('data'), 'plan.pdf', {
        notePath: 'notes/work/q3/Review.md'
      })

      expect(result.path?.startsWith('../../../attachments/note123/')).toBe(true)
    })

    it('falls back to an absolute URL when the note path is unknown', async () => {
      // Not a failure: this is what every attachment carried before the ref
      // became note-relative, so an unindexed note is left no worse off.
      const result = await saveAttachment('note123', Buffer.from('data'), 'plan.pdf')

      expect(result.success).toBe(true)
      expect(result.path?.startsWith('memry-file://')).toBe(true)
    })

    it('writes the bytes under the note folder whichever ref shape it returns', async () => {
      const result = await saveAttachment('note123', Buffer.from('data'), 'plan.pdf', {
        notePath: 'notes/Meeting.md'
      })

      const filename = path.basename(result.path!)
      expect(fs.existsSync(path.join(tempVault.path, 'attachments', 'note123', filename))).toBe(
        true
      )
    })

    it('saves a 60MB PDF that no sync plan would accept', async () => {
      // The whole point of the 100MB cap: this file is far past every plan's
      // per-file sync limit, and it still lands in the vault. Sync refuses it
      // separately (file_too_large, no retry) and it stays on this device.
      const data = Buffer.alloc(60 * 1024 * 1024)

      const result = await saveAttachment('note123', data, 'thesis.pdf')

      expect(result.success).toBe(true)
      expect(result.size).toBe(data.length)
      expect(result.mimeType).toBe('application/pdf')
      expect(result.type).toBe('file')
    })
  })

  describe('deleteAttachment', () => {
    it('T393: deletes specific attachment', async () => {
      // Create attachment first
      const data = Buffer.from('data')
      const saveResult = await saveAttachment('note123', data, 'test.png')
      expect(saveResult.success).toBe(true)

      // Get the filename from the path
      const filename = path.basename(saveResult.path!)

      await deleteAttachment('note123', filename)

      const filePath = path.join(tempVault.path, 'attachments', 'note123', filename)
      expect(fs.existsSync(filePath)).toBe(false)
    })

    it('T393: does not throw for non-existent attachment', async () => {
      await expect(deleteAttachment('note123', 'nonexistent.png')).resolves.not.toThrow()
    })

    it('#2077: keeps the file when another note still references it', async () => {
      const saveResult = await saveAttachment('note123', Buffer.from('pdf'), 'report.pdf')
      const filename = path.basename(saveResult.path!)
      referenceScan.findNotesReferencingAttachment.mockReturnValueOnce({
        referencedBy: ['note-b'],
        complete: true
      })

      const outcome = await deleteAttachment('note123', filename)

      expect(outcome).toEqual({ deleted: false, referencedBy: ['note-b'] })
      expect(fs.existsSync(path.join(tempVault.path, 'attachments', 'note123', filename))).toBe(
        true
      )
    })

    it('#2077: keeps the file when the reference scan could not complete', async () => {
      const saveResult = await saveAttachment('note123', Buffer.from('pdf'), 'report.pdf')
      const filename = path.basename(saveResult.path!)
      referenceScan.findNotesReferencingAttachment.mockReturnValueOnce({
        referencedBy: [],
        complete: false
      })

      const outcome = await deleteAttachment('note123', filename)

      expect(outcome.deleted).toBe(false)
      expect(fs.existsSync(path.join(tempVault.path, 'attachments', 'note123', filename))).toBe(
        true
      )
    })

    it('#2077: asks about the file the owning note is deleting, excluding itself', async () => {
      const saveResult = await saveAttachment('note123', Buffer.from('pdf'), 'report.pdf')
      const filename = path.basename(saveResult.path!)

      await deleteAttachment('note123', filename)

      expect(referenceScan.findNotesReferencingAttachment).toHaveBeenCalledWith(
        { ownerNoteId: 'note123', filename },
        { excludeNoteId: 'note123' }
      )
    })
  })

  describe('deleteNoteAttachments', () => {
    it('T393: deletes entire note attachments folder', async () => {
      // Create attachments
      await saveAttachment('note123', Buffer.from('data1'), 'file1.png')
      await saveAttachment('note123', Buffer.from('data2'), 'file2.png')

      await deleteNoteAttachments('note123')

      const folderPath = path.join(tempVault.path, 'attachments', 'note123')
      expect(fs.existsSync(folderPath)).toBe(false)
    })

    it('T393: succeeds if folder does not exist', async () => {
      await expect(deleteNoteAttachments('nonexistent')).resolves.not.toThrow()
    })

    it('#2077: keeps a shared file and the folder holding it', async () => {
      const shared = await saveAttachment('note123', Buffer.from('pdf'), 'shared.pdf')
      await saveAttachment('note123', Buffer.from('data'), 'solo.png')
      const sharedName = path.basename(shared.path!)
      referenceScan.findNotesReferencingAttachment.mockImplementation((target) =>
        target.filename === sharedName
          ? { referencedBy: ['note-b'], complete: true }
          : { referencedBy: [], complete: true }
      )

      await deleteNoteAttachments('note123')

      const folder = path.join(tempVault.path, 'attachments', 'note123')
      expect(fs.existsSync(path.join(folder, sharedName))).toBe(true)
      expect(fs.readdirSync(folder)).toEqual([sharedName])
    })

    it('#2077: keeps the folder when something that is not a file is in it', async () => {
      await saveAttachment('note123', Buffer.from('data'), 'solo.png')
      const folder = path.join(tempVault.path, 'attachments', 'note123')
      fs.mkdirSync(path.join(folder, 'nested'))

      await deleteNoteAttachments('note123')

      // The attachment went; the thing this code does not understand stayed.
      expect(fs.readdirSync(folder)).toEqual(['nested'])
    })

    it('#2077: reports a delete failure rather than swallowing it', async () => {
      await saveAttachment('note123', Buffer.from('data'), 'solo.png')
      const folder = path.join(tempVault.path, 'attachments', 'note123')
      fs.chmodSync(folder, 0o500)
      try {
        await expect(deleteNoteAttachments('note123')).rejects.toThrow(AttachmentError)
      } finally {
        fs.chmodSync(folder, 0o700)
      }
    })
  })

  describe('listNoteAttachments', () => {
    it('T394: lists all attachments for note', async () => {
      // Create attachments
      await saveAttachment('note123', Buffer.from('data1'), 'image.png')
      await saveAttachment('note123', Buffer.from('data2'), 'doc.pdf')

      const attachments = await listNoteAttachments('note123')

      expect(attachments.length).toBe(2)
      expect(attachments.some((a) => a.type === 'image')).toBe(true)
      expect(attachments.some((a) => a.type === 'file')).toBe(true)
    })

    it('keeps absolute URLs, unlike the ref a note carries', async () => {
      // This listing answers "where is this file on this machine" for IPC/MCP
      // callers; nothing writes it into a note, so it must stay openable as-is.
      await saveAttachment('note123', Buffer.from('data'), 'image.png', {
        notePath: 'notes/Meeting.md'
      })

      const [attachment] = await listNoteAttachments('note123')

      expect(attachment.path.startsWith('memry-file://')).toBe(true)
    })

    it('T394: returns empty array for note without attachments', async () => {
      const attachments = await listNoteAttachments('nonexistent')

      expect(attachments).toEqual([])
    })

    it('skips OS droppings like .DS_Store (#1713)', async () => {
      await saveAttachment('note123', Buffer.from('data'), 'doc.pdf')
      fs.writeFileSync(path.join(tempVault.path, 'attachments', 'note123', '.DS_Store'), 'junk')

      const attachments = await listNoteAttachments('note123')

      expect(attachments.length).toBe(1)
      expect(attachments[0].filename.endsWith('doc.pdf')).toBe(true)
    })

    it('T394: includes size and mimeType', async () => {
      const data = Buffer.from('test data')
      await saveAttachment('note123', data, 'test.png')

      const attachments = await listNoteAttachments('note123')

      expect(attachments[0].size).toBe(data.length)
      expect(attachments[0].mimeType).toBe('image/png')
    })
  })

  describe('saveAttachment with extraAllowedExtensions', () => {
    it('accepts a listed extra extension for this call only', async () => {
      const result = await saveAttachment('note123', Buffer.from('deck'), 'slides.ppt', {
        extraAllowedExtensions: ['ppt']
      })
      expect(result.success).toBe(true)
      expect(result.type).toBe('file')
      expect(result.name).toBe('slides.ppt')

      // Without the override the same file is still rejected.
      const rejected = await saveAttachment('note123', Buffer.from('deck'), 'slides2.ppt')
      expect(rejected.success).toBe(false)
      expect(rejected.error).toContain('not allowed')
    })

    it('does not accept extensions outside the override list', async () => {
      const result = await saveAttachment('note123', Buffer.from('bin'), 'tool.exe', {
        extraAllowedExtensions: ['ppt']
      })
      expect(result.success).toBe(false)
    })

    it('still enforces the size cap for extra extensions', async () => {
      const big = Buffer.alloc(MAX_FILE_SIZE + 1)
      const result = await saveAttachment('note123', big, 'movie.mp4', {
        extraAllowedExtensions: ['mp4']
      })
      expect(result.success).toBe(false)
      expect(result.error).toContain('too large')
    })
  })

  describe('attachmentExists', () => {
    it('T394: returns true for existing attachment', async () => {
      const saveResult = await saveAttachment('note123', Buffer.from('data'), 'test.png')
      const filename = path.basename(saveResult.path!)

      const exists = attachmentExists('note123', filename)

      expect(exists).toBe(true)
    })

    it('T394: returns false for non-existent attachment', async () => {
      const exists = attachmentExists('note123', 'nonexistent.png')

      expect(exists).toBe(false)
    })
  })
})
