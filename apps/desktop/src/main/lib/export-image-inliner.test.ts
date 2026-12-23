import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ warn: vi.fn() }))

vi.mock('./logger', () => ({
  createLogger: () => ({ warn: mocks.warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

import { toMemryFileUrl } from './paths'
import { inlineExportImages } from './export-image-inliner'

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)
const PNG_BASE64 = PNG_BYTES.toString('base64')

const NOTE_ID = 'note-a'

let vaultPath: string
let outsidePath: string

beforeEach(() => {
  mocks.warn.mockClear()
  vaultPath = mkdtempSync(path.join(tmpdir(), 'memry-export-vault-'))
  outsidePath = mkdtempSync(path.join(tmpdir(), 'memry-export-outside-'))
  mkdirSync(path.join(vaultPath, 'attachments', 'note-a'), { recursive: true })
  mkdirSync(path.join(vaultPath, 'Folder'), { recursive: true })
  writeFileSync(path.join(vaultPath, 'attachments', 'note-a', 'photo.png'), PNG_BYTES)
})

afterEach(() => {
  rmSync(vaultPath, { recursive: true, force: true })
  rmSync(outsidePath, { recursive: true, force: true })
})

describe('inlineExportImages', () => {
  it('inlines a note-relative image as a data URI carrying the file bytes', async () => {
    const html = await inlineExportImages(
      '<p><img src="../attachments/note-a/photo.png" alt="pic"></p>',
      { noteId: NOTE_ID, notePath: 'Folder/Note.md', vaultPath }
    )

    expect(html).toBe(`<p><img src="data:image/png;base64,${PNG_BASE64}" alt="pic"></p>`)
  })

  it('resolves a relative ref for a note that sits at the vault root', async () => {
    const html = await inlineExportImages('<img src="attachments/note-a/photo.png">', {
      noteId: NOTE_ID,
      notePath: 'Note.md',
      vaultPath
    })

    expect(html).toBe(`<img src="data:image/png;base64,${PNG_BASE64}">`)
  })

  it('percent-decodes a relative ref before reading it off disk', async () => {
    writeFileSync(path.join(vaultPath, 'attachments', 'note-a', 'my photo.png'), PNG_BYTES)

    const html = await inlineExportImages('<img src="attachments/note-a/my%20photo.png">', {
      noteId: NOTE_ID,
      notePath: 'Note.md',
      vaultPath
    })

    expect(html).toBe(`<img src="data:image/png;base64,${PNG_BASE64}">`)
  })

  it('inlines an image that lives outside the vault', async () => {
    const outside = path.join(outsidePath, 'outside.png')
    writeFileSync(outside, PNG_BYTES)

    const html = await inlineExportImages(`<img src="${outside}">`, {
      noteId: NOTE_ID,
      notePath: 'Folder/Note.md',
      vaultPath
    })

    expect(html).toBe(`<img src="data:image/png;base64,${PNG_BASE64}">`)
  })

  it('inlines an outside-the-vault image referenced by file:// URL', async () => {
    const outside = path.join(outsidePath, 'outside.png')
    writeFileSync(outside, PNG_BYTES)

    const html = await inlineExportImages(`<img src="${pathToFileURL(outside).href}">`, {
      noteId: NOTE_ID,
      notePath: 'Folder/Note.md',
      vaultPath
    })

    expect(html).toBe(`<img src="data:image/png;base64,${PNG_BASE64}">`)
  })

  it('inlines a legacy memry-file:// ref', async () => {
    const outside = path.join(outsidePath, 'my photo.png')
    writeFileSync(outside, PNG_BYTES)

    const html = await inlineExportImages(`<img src="${toMemryFileUrl(outside)}">`, {
      noteId: NOTE_ID,
      notePath: 'Folder/Note.md',
      vaultPath
    })

    expect(html).toBe(`<img src="data:image/png;base64,${PNG_BASE64}">`)
  })

  it('leaves an unreadable path untouched and logs it', async () => {
    const source = '<img src="attachments/note-a/missing.png">'

    const html = await inlineExportImages(source, {
      noteId: NOTE_ID,
      notePath: 'Note.md',
      vaultPath
    })

    expect(html).toBe(source)
    expect(mocks.warn).toHaveBeenCalledWith(
      'Export could not inline an image, leaving the reference as written',
      expect.objectContaining({ src: 'attachments/note-a/missing.png' })
    )
  })

  it('leaves data:, http: and https: sources alone without reading disk', async () => {
    const source =
      '<img src="data:image/gif;base64,R0lGOD"><img src="https://example.com/a.png"><img src="http://example.com/b.png">'

    expect(
      await inlineExportImages(source, { noteId: NOTE_ID, notePath: 'Note.md', vaultPath })
    ).toBe(source)
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it('leaves a ref that climbs above the vault root untouched', async () => {
    // The file the climb lands on when `..` is collapsed instead of rejected.
    // Without the guard this would be inlined from the vault root.
    writeFileSync(path.join(vaultPath, 'escape.png'), PNG_BYTES)
    const source = '<img src="../../escape.png">'

    expect(
      await inlineExportImages(source, { noteId: NOTE_ID, notePath: 'Folder/Note.md', vaultPath })
    ).toBe(source)
  })

  it('leaves a readable file whose extension is not a known image type', async () => {
    writeFileSync(path.join(vaultPath, 'attachments', 'note-a', 'photo.heic'), PNG_BYTES)
    const source = '<img src="attachments/note-a/photo.heic">'

    expect(
      await inlineExportImages(source, { noteId: NOTE_ID, notePath: 'Note.md', vaultPath })
    ).toBe(source)
    expect(mocks.warn).toHaveBeenCalledWith(
      'Export skipped a reference that is not a known image type',
      expect.objectContaining({ src: 'attachments/note-a/photo.heic' })
    )
  })

  it('never embeds a non-image file the note points at by absolute path', async () => {
    const secret = path.join(outsidePath, 'id_rsa')
    writeFileSync(secret, 'PRIVATE KEY BYTES')

    for (const src of [secret, pathToFileURL(secret).href, toMemryFileUrl(secret)]) {
      const source = `<img src="${src}">`
      const html = await inlineExportImages(source, {
        noteId: NOTE_ID,
        notePath: 'Folder/Note.md',
        vaultPath
      })

      expect(html).toBe(source)
      expect(html).not.toContain('PRIVATE KEY BYTES')
      expect(html).not.toContain(Buffer.from('PRIVATE KEY BYTES').toString('base64'))
    }
  })

  it('inlines every extension on the image allowlist', async () => {
    const cases: Array<[string, string]> = [
      ['a.png', 'image/png'],
      ['a.jpg', 'image/jpeg'],
      ['a.jpeg', 'image/jpeg'],
      ['a.gif', 'image/gif'],
      ['a.webp', 'image/webp'],
      ['a.svg', 'image/svg+xml'],
      ['a.bmp', 'image/bmp'],
      ['a.avif', 'image/avif'],
      ['a.ico', 'image/x-icon']
    ]

    for (const [filename, mime] of cases) {
      writeFileSync(path.join(vaultPath, 'attachments', 'note-a', filename), PNG_BYTES)
      const html = await inlineExportImages(`<img src="attachments/note-a/${filename}">`, {
        noteId: NOTE_ID,
        notePath: 'Note.md',
        vaultPath
      })

      expect(html).toBe(`<img src="data:${mime};base64,${PNG_BASE64}">`)
    }
  })

  it('falls back to the raw ref when the percent-encoding is malformed', async () => {
    writeFileSync(path.join(vaultPath, 'attachments', 'note-a', '%E0%A4%A.png'), PNG_BYTES)

    const html = await inlineExportImages('<img src="attachments/note-a/%E0%A4%A.png">', {
      noteId: NOTE_ID,
      notePath: 'Note.md',
      vaultPath
    })

    expect(html).toBe(`<img src="data:image/png;base64,${PNG_BASE64}">`)
  })

  it('leaves a malformed file: or memry-file: URL untouched instead of throwing', async () => {
    for (const src of ['file://host/photo.png', 'memry-file://local/%E0%A4%A.png']) {
      const source = `<img src="${src}">`

      expect(
        await inlineExportImages(source, { noteId: NOTE_ID, notePath: 'Note.md', vaultPath })
      ).toBe(source)
    }
  })

  it('rewrites every occurrence of a repeated image and keeps the original quoting', async () => {
    const html = await inlineExportImages(
      '<img src="attachments/note-a/photo.png"><img src=\'attachments/note-a/photo.png\'>',
      { noteId: NOTE_ID, notePath: 'Note.md', vaultPath }
    )

    expect(html).toBe(
      `<img src="data:image/png;base64,${PNG_BASE64}"><img src='data:image/png;base64,${PNG_BASE64}'>`
    )
  })

  it('leaves the html alone when the note path or the vault path is unknown', async () => {
    const source = '<img src="attachments/note-a/photo.png">'

    expect(
      await inlineExportImages(source, { noteId: NOTE_ID, notePath: undefined, vaultPath })
    ).toBe(source)
    expect(
      await inlineExportImages(source, { noteId: NOTE_ID, notePath: 'Note.md', vaultPath: null })
    ).toBe(source)
  })

  it('does not touch a src attribute that is not on an img tag', async () => {
    const source = '<script src="attachments/note-a/photo.png"></script>'

    expect(
      await inlineExportImages(source, { noteId: NOTE_ID, notePath: 'Note.md', vaultPath })
    ).toBe(source)
  })

  // The rule the editor shows and sync uploads by (#6703).
  describe('a nested note linking attachments/images/photo.png', () => {
    const source = '<img src="attachments/images/photo.png">'
    const exported = (): Promise<string> =>
      inlineExportImages(source, {
        noteId: NOTE_ID,
        notePath: 'Projects/Deep/Nested.md',
        vaultPath
      })
    const place = (relative: string, bytes: Buffer): void => {
      mkdirSync(path.dirname(path.join(vaultPath, relative)), { recursive: true })
      writeFileSync(path.join(vaultPath, relative), bytes)
    }

    it('inlines the root file when nothing is beside the note', async () => {
      place('attachments/images/photo.png', PNG_BYTES)

      expect(await exported()).toBe(`<img src="data:image/png;base64,${PNG_BASE64}">`)
    })

    it('inlines the file beside the note over the root file', async () => {
      const beside = Buffer.from('beside bytes')
      place('attachments/images/photo.png', PNG_BYTES)
      place('Projects/Deep/attachments/images/photo.png', beside)

      expect(await exported()).toBe(
        `<img src="data:image/png;base64,${beside.toString('base64')}">`
      )
    })
  })
})
