/**
 * Tests for attachment-actions.ts — resolve / reveal / open for attachment
 * blocks. The path validation here is the security boundary: a block url is
 * caller-supplied data and must never hand a path outside the vault to the OS.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

const showItemInFolder = vi.fn()
const openPath = vi.fn().mockResolvedValue('')

vi.mock('electron', () => ({
  shell: {
    showItemInFolder: (...args: unknown[]) => showItemInFolder(...args),
    openPath: (...args: unknown[]) => openPath(...args)
  }
}))

const getNoteCacheById = vi.fn()
vi.mock('@main/database/queries/notes', () => ({
  getNoteCacheById: (...args: unknown[]) => getNoteCacheById(...args)
}))

let indexOpen = true
vi.mock('../database', () => ({
  getIndexDatabase: () => ({}),
  isIndexDatabaseInitialized: () => indexOpen
}))

let vaultPath = ''
vi.mock('./notes-io', () => ({
  getVaultRoot: () => vaultPath
}))

import {
  resolveAttachment,
  revealAttachmentInFinder,
  openAttachmentExternal
} from './attachment-actions'
import { cachedNotePath, resolveVaultRefUrl } from './attachment-ref'
import { NoteError, NoteErrorCode } from '../lib/errors'

const NOTE_ID = 'n1'
const NOTE_PATH = 'notes/My Note.md'

function writeAttachment(relative: string): string {
  const absolute = path.join(vaultPath, relative)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, 'pdf-bytes')
  return absolute
}

beforeEach(() => {
  vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'attachment-actions-'))
  getNoteCacheById.mockImplementation((_db: unknown, id: string) =>
    id === NOTE_ID ? { path: NOTE_PATH } : undefined
  )
  indexOpen = true
  showItemInFolder.mockClear()
  openPath.mockClear()
})

afterEach(() => {
  fs.rmSync(vaultPath, { recursive: true, force: true })
})

// A renderer file url names its note by id; the path comes from the index (#6703).
describe('resolveVaultRefUrl with the index lookup', () => {
  const urlFor = (ref: string): { url: string; requested: string } => {
    const requested = path.join(vaultPath, 'notes', ref)
    return {
      url: `memry-file://local${requested}?${new URLSearchParams({ id: NOTE_ID, ref })}`,
      requested
    }
  }

  it('resolves a nested note ref against the indexed note path', () => {
    const root = writeAttachment('attachments/images/photo.png')
    const { url, requested } = urlFor('attachments/images/photo.png')

    expect(resolveVaultRefUrl(url, requested, [vaultPath], cachedNotePath)).toBe(root)
  })

  it('resolves nothing while no index is open', () => {
    writeAttachment('attachments/images/photo.png')
    indexOpen = false
    const { url, requested } = urlFor('attachments/images/photo.png')

    expect(resolveVaultRefUrl(url, requested, [vaultPath], cachedNotePath)).toBeNull()
  })
})

describe('shared attachment references (#2077)', () => {
  it('resolves a ref into another note’s attachments folder', () => {
    const absolute = writeAttachment('attachments/owner-note/k3f9x2-report.pdf')

    const result = resolveAttachment(NOTE_ID, '../attachments/owner-note/k3f9x2-report.pdf')

    expect(result.absolutePath).toBe(absolute)
    expect(result.exists).toBe(true)
  })

  it('self-heals a shared ref after the owning note renames the file', () => {
    // The owner renamed `k3f9x2-report.pdf` to `k3f9x2-invoice.pdf`; the
    // borrowing note's body still names the old one. Self-heal matches on the
    // nanoid prefix inside the owner's folder, so the embed keeps rendering
    // instead of going blank.
    writeAttachment('attachments/owner-note/k3f9x2-invoice.pdf')

    const result = resolveAttachment(NOTE_ID, '../attachments/owner-note/k3f9x2-report.pdf')

    expect(path.basename(result.absolutePath)).toBe('k3f9x2-invoice.pdf')
    expect(result.exists).toBe(true)
  })

  it('still refuses a ref that climbs out of the vault', () => {
    expect(() => resolveAttachment(NOTE_ID, '../../../../etc/passwd')).toThrow(NoteError)
  })
})

describe('resolveAttachment', () => {
  it('resolves a note-relative ref to the on-disk path', () => {
    const absolute = writeAttachment('attachments/n1/k3f9x2-report.pdf')

    const result = resolveAttachment(NOTE_ID, '../attachments/n1/k3f9x2-report.pdf')

    expect(result).toEqual({
      absolutePath: absolute,
      storedFilename: 'k3f9x2-report.pdf',
      exists: true
    })
  })

  it('resolves a mobile root-relative ref for a nested note', () => {
    const absolute = writeAttachment('attachments/n1/k3f9x2-mobile.pdf')

    const result = resolveAttachment(NOTE_ID, 'attachments/n1/k3f9x2-mobile.pdf')

    expect(result).toEqual({
      absolutePath: absolute,
      storedFilename: 'k3f9x2-mobile.pdf',
      exists: true
    })
  })

  it('keeps another note id relative to the current note', () => {
    const absolute = writeAttachment('notes/attachments/other-note/k3f9x2-other.pdf')

    const result = resolveAttachment(NOTE_ID, 'attachments/other-note/k3f9x2-other.pdf')

    expect(result.absolutePath).toBe(absolute)
    expect(result.exists).toBe(true)
  })

  it('resolves a nested note’s attachments ref to the root shared folder when nothing is beside the note (#6677)', () => {
    const absolute = writeAttachment('attachments/images/x.jpg')

    const result = resolveAttachment(NOTE_ID, 'attachments/images/x.jpg')

    expect(result.absolutePath).toBe(absolute)
    expect(result.exists).toBe(true)
  })

  it('keeps a nested note’s attachments ref beside the note when that file exists (#6677)', () => {
    writeAttachment('attachments/images/x.jpg')
    const beside = writeAttachment('notes/attachments/images/x.jpg')

    expect(resolveAttachment(NOTE_ID, 'attachments/images/x.jpg').absolutePath).toBe(beside)
  })

  it('falls back to the root shared folder for a ./attachments ref too (#6677)', () => {
    const absolute = writeAttachment('attachments/images/x.jpg')

    expect(resolveAttachment(NOTE_ID, './attachments/images/x.jpg').absolutePath).toBe(absolute)
    expect(resolveAttachment(NOTE_ID, './/attachments/images/x.jpg').absolutePath).toBe(absolute)
  })

  it('never falls back to the root for an attachments ref with a .. segment (#6677)', () => {
    writeAttachment('Foo.md')

    expect(resolveAttachment(NOTE_ID, 'attachments/../Foo.md').absolutePath).toBe(
      path.join(vaultPath, 'notes/Foo.md')
    )
    expect(resolveAttachment(NOTE_ID, 'attachments/../Foo.md').exists).toBe(false)
  })

  it('rejects a mobile root-relative ref that escapes the vault', () => {
    expect(() => resolveAttachment(NOTE_ID, 'attachments/n1/../../../etc/passwd')).toThrow(
      expect.objectContaining({ code: NoteErrorCode.INVALID_PATH })
    )
  })

  it('decodes percent-encoded refs', () => {
    const absolute = writeAttachment('attachments/n1/k3f9x2-my report.pdf')

    const result = resolveAttachment(NOTE_ID, '../attachments/n1/k3f9x2-my%20report.pdf')

    expect(result.absolutePath).toBe(absolute)
    expect(result.exists).toBe(true)
  })

  it('reports a missing file with exists: false and still names the stored file', () => {
    const result = resolveAttachment(NOTE_ID, '../attachments/n1/k3f9x2-late.pdf')

    expect(result.exists).toBe(false)
    expect(result.storedFilename).toBe('k3f9x2-late.pdf')
  })

  it('self-heals an externally renamed file via its unique prefix match (#1713)', () => {
    const renamed = writeAttachment('attachments/n1/k3f9x2-report-final.pdf')

    const result = resolveAttachment(NOTE_ID, '../attachments/n1/k3f9x2-report.pdf')

    expect(result).toEqual({
      absolutePath: renamed,
      storedFilename: 'k3f9x2-report-final.pdf',
      exists: true
    })
  })

  it('leaves an ambiguous rename broken, still naming the expected file', () => {
    writeAttachment('attachments/n1/k3f9x2-a.pdf')
    writeAttachment('attachments/n1/k3f9x2-b.pdf')

    const result = resolveAttachment(NOTE_ID, '../attachments/n1/k3f9x2-report.pdf')

    expect(result.exists).toBe(false)
    expect(result.storedFilename).toBe('k3f9x2-report.pdf')
  })

  it('rejects a ref that escapes the vault', () => {
    expect(() => resolveAttachment(NOTE_ID, '../../../../etc/passwd')).toThrow(
      expect.objectContaining({ code: NoteErrorCode.INVALID_PATH })
    )
  })

  it('rejects non-vault urls (http, absolute filesystem paths)', () => {
    for (const url of ['https://example.com/x.pdf', '/etc/passwd', '\\\\server\\share\\x.pdf']) {
      expect(() => resolveAttachment(NOTE_ID, url)).toThrow(
        expect.objectContaining({ code: NoteErrorCode.INVALID_PATH })
      )
    }
  })

  it('throws NOT_FOUND for an unknown note id', () => {
    expect(() => resolveAttachment('missing', '../attachments/n1/f.pdf')).toThrow(NoteError)
    let err: unknown
    try {
      resolveAttachment('missing', '../attachments/n1/f.pdf')
    } catch (thrown) {
      err = thrown
    }
    expect((err as NoteError).code).toBe(NoteErrorCode.NOT_FOUND)
  })

  it('accepts a legacy absolute memry-file url inside this vault', () => {
    const absolute = writeAttachment('attachments/n1/k3f9x2-old.pdf')
    const url = `memry-file://local${absolute}`

    const result = resolveAttachment(NOTE_ID, url)

    expect(result.absolutePath).toBe(absolute)
    expect(result.exists).toBe(true)
  })

  it('remaps a legacy absolute url written on another device', () => {
    const absolute = writeAttachment('attachments/n1/k3f9x2-remote.pdf')
    const url = 'memry-file://local/Users/other/OtherVault/attachments/n1/k3f9x2-remote.pdf'

    const result = resolveAttachment(NOTE_ID, url)

    expect(result.absolutePath).toBe(absolute)
    expect(result.exists).toBe(true)
  })

  it('falls back to the local candidate path for a cross-device url not yet synced', () => {
    const url = 'memry-file://local/Users/other/OtherVault/attachments/n1/k3f9x2-late.pdf'

    const result = resolveAttachment(NOTE_ID, url)

    expect(result.absolutePath).toBe(path.join(vaultPath, 'attachments', 'n1', 'k3f9x2-late.pdf'))
    expect(result.exists).toBe(false)
  })

  it('rejects a legacy url whose attachments tail traverses upward', () => {
    const url = 'memry-file://local/Users/other/vault/attachments/../../../etc/passwd'

    expect(() => resolveAttachment(NOTE_ID, url)).toThrow(
      expect.objectContaining({ code: NoteErrorCode.INVALID_PATH })
    )
  })
})

describe('revealAttachmentInFinder', () => {
  it('shows the resolved file in the OS file manager', () => {
    const absolute = writeAttachment('attachments/n1/k3f9x2-report.pdf')

    revealAttachmentInFinder(NOTE_ID, '../attachments/n1/k3f9x2-report.pdf')

    expect(showItemInFolder).toHaveBeenCalledWith(absolute)
  })

  it('throws instead of revealing a file that is not on disk', () => {
    expect(() => revealAttachmentInFinder(NOTE_ID, '../attachments/n1/k3f9x2-late.pdf')).toThrow(
      expect.objectContaining({ code: NoteErrorCode.NOT_FOUND })
    )
    expect(showItemInFolder).not.toHaveBeenCalled()
  })
})

describe('openAttachmentExternal', () => {
  it('opens the resolved file with the OS default app', async () => {
    const absolute = writeAttachment('attachments/n1/k3f9x2-report.pdf')

    await openAttachmentExternal(NOTE_ID, '../attachments/n1/k3f9x2-report.pdf')

    expect(openPath).toHaveBeenCalledWith(absolute)
  })

  it('throws instead of opening a file that is not on disk', async () => {
    await expect(
      openAttachmentExternal(NOTE_ID, '../attachments/n1/k3f9x2-late.pdf')
    ).rejects.toThrow(expect.objectContaining({ code: NoteErrorCode.NOT_FOUND }))
    expect(openPath).not.toHaveBeenCalled()
  })
})
