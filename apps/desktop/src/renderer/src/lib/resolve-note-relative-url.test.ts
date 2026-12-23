import { describe, it, expect } from 'vitest'
import { noteRelativeRef, resolveNoteRelativeUrl } from './resolve-note-relative-url'

const VAULT = '/Users/me/vault'
const NOTE = 'People (1)/Person.md'
const MOBILE_NOTE_ID = '1ydx477h6jib'
const MOBILE_NOTE = 'movies/Watchlist 2026.md'

/** The URL without the note-ref query main resolves it by. */
const resolvedPath = (...args: Parameters<typeof resolveNoteRelativeUrl>): string =>
  resolveNoteRelativeUrl(...args).split('?')[0]

describe('resolveNoteRelativeUrl', () => {
  // Main serves the file `resolveVaultRef` names from these (#6703).
  // The note path and title never leave in the URL; main looks the path up by id.
  it('carries only the note id and the raw ref to main', () => {
    const url = new URL(resolveNoteRelativeUrl('attachments/images/my%20a.png', NOTE, VAULT, 'n1'))

    expect(Object.fromEntries(url.searchParams)).toEqual({
      id: 'n1',
      ref: 'attachments/images/my%20a.png'
    })
  })

  it('adds no query without a note id', () => {
    expect(resolveNoteRelativeUrl('a.png', NOTE, VAULT)).toBe(
      'memry-file://local/Users/me/vault/People%20(1)/a.png'
    )
  })

  it('resolves a sibling-folder ref against the note directory', () => {
    expect(resolvedPath('../Images/Media/a.png', NOTE, VAULT)).toBe(
      'memry-file://local/Users/me/vault/Images/Media/a.png'
    )
  })

  it('resolves a same-folder ref', () => {
    expect(resolvedPath('a.png', NOTE, VAULT)).toBe(
      'memry-file://local/Users/me/vault/People%20(1)/a.png'
    )
  })

  it('resolves a ref from a note at the vault root', () => {
    expect(resolvedPath('Images/a.png', 'Root.md', VAULT)).toBe(
      'memry-file://local/Users/me/vault/Images/a.png'
    )
  })

  it('resolves a mobile attachment ref from the vault root for a nested note', () => {
    expect(
      resolvedPath(
        `attachments/${MOBILE_NOTE_ID}/IMG_0001.jpeg`,
        MOBILE_NOTE,
        VAULT,
        MOBILE_NOTE_ID
      )
    ).toBe('memry-file://local/Users/me/vault/attachments/1ydx477h6jib/IMG_0001.jpeg')
  })

  it('keeps an attachments path for another id relative to the note', () => {
    expect(
      resolvedPath('attachments/another-note/photo.png', MOBILE_NOTE, VAULT, MOBILE_NOTE_ID)
    ).toBe('memry-file://local/Users/me/vault/movies/attachments/another-note/photo.png')
  })

  it('leaves a mobile attachment ref untouched when it escapes the vault', () => {
    const ref = `attachments/${MOBILE_NOTE_ID}/../../../etc/passwd`

    expect(resolvedPath(ref, MOBILE_NOTE, VAULT, MOBILE_NOTE_ID)).toBe(ref)
  })

  it('decodes percent-encoded refs before resolving', () => {
    expect(resolvedPath('../Images/my%20photo.png', NOTE, VAULT)).toBe(
      'memry-file://local/Users/me/vault/Images/my%20photo.png'
    )
  })

  it('collapses . and redundant separators', () => {
    expect(resolvedPath('./sub//a.png', NOTE, VAULT)).toBe(
      'memry-file://local/Users/me/vault/People%20(1)/sub/a.png'
    )
  })

  it.each([
    ['https://example.com/a.png'],
    ['http://example.com/a.png'],
    ['data:image/png;base64,iVBOR'],
    ['blob:abc-123'],
    ['memry-file://local/Users/me/vault/attachments/n1/ab-a.png'],
    ['C:/Users/me/a.png']
  ])('leaves %s untouched', (url) => {
    expect(resolvedPath(url, NOTE, VAULT)).toBe(url)
  })

  it('leaves vault-absolute paths untouched', () => {
    expect(resolvedPath('/Images/a.png', NOTE, VAULT)).toBe('/Images/a.png')
  })

  it('leaves the url untouched when it would escape the vault', () => {
    expect(resolvedPath('../../../etc/passwd', NOTE, VAULT)).toBe('../../../etc/passwd')
  })

  // `toMemryFileUrl` rewrites `\` to `/`, so a backslash ref that slipped past
  // the guard as one opaque segment would only become a traversal afterwards.
  it('treats backslashes as separators when resolving', () => {
    expect(resolvedPath('..\\Images\\Media\\a.png', NOTE, VAULT)).toBe(
      'memry-file://local/Users/me/vault/Images/Media/a.png'
    )
    expect(resolvedPath('sub\\a.png', NOTE, VAULT)).toBe(
      'memry-file://local/Users/me/vault/People%20(1)/sub/a.png'
    )
  })

  it('leaves a backslash ref untouched when it would escape the vault', () => {
    expect(resolvedPath('..\\..\\..\\etc\\passwd', NOTE, VAULT)).toBe('..\\..\\..\\etc\\passwd')
  })

  it.each([['\\Images\\a.png'], ['\\\\server\\share\\a.png']])(
    'leaves the leading-backslash ref %s untouched',
    (url) => {
      expect(resolvedPath(url, NOTE, VAULT)).toBe(url)
    }
  )

  it('leaves the url untouched without a note path or vault path', () => {
    expect(resolvedPath('a.png', undefined, VAULT)).toBe('a.png')
    expect(resolvedPath('a.png', NOTE, null)).toBe('a.png')
  })

  it('returns empty input as-is', () => {
    expect(resolvedPath('', NOTE, VAULT)).toBe('')
  })

  // A Capacities export copied straight into a vault: emoji + spaces + parens in
  // the note path, media in a sibling folder.
  it('handles a Capacities export laid out in the vault', () => {
    expect(
      resolvedPath(
        '../Images/Media/01KX65VSYZ9NBBNP9PG7ARJKD2.png',
        'People (1)/🙋♂️ How to Use This People Object.md',
        '/Users/me/vault/cap'
      )
    ).toBe('memry-file://local/Users/me/vault/cap/Images/Media/01KX65VSYZ9NBBNP9PG7ARJKD2.png')
  })
})

describe('noteRelativeRef', () => {
  // Mirrors `noteRelativeRef` in apps/desktop/src/main/lib/paths.ts, which
  // covers the same cases — the renderer cannot import from main.
  it('climbs out of the note folder to reach the attachments tree', () => {
    expect(noteRelativeRef('notes/Meeting.md', 'attachments/note123/abc-plan.pdf')).toBe(
      '../attachments/note123/abc-plan.pdf'
    )
  })

  it('needs no climb for a note at the vault root', () => {
    expect(noteRelativeRef('Meeting.md', 'attachments/n/x.png')).toBe('attachments/n/x.png')
  })

  it('climbs once per nested folder', () => {
    expect(noteRelativeRef('notes/work/q3/Review.md', 'attachments/n/x.png')).toBe(
      '../../../attachments/n/x.png'
    )
  })

  it('keeps the shared prefix instead of climbing past it', () => {
    expect(noteRelativeRef('notes/Trip.md', 'notes/images/photo.png')).toBe('images/photo.png')
  })

  it('emits forward slashes for a Windows-shaped input', () => {
    expect(noteRelativeRef('notes\\work\\Trip.md', 'attachments\\n\\x.png')).toBe(
      '../../attachments/n/x.png'
    )
  })

  // The round trip that matters: what this writes, the render-time resolver
  // has to be able to turn back into a file inside the vault.
  it('round-trips through resolveNoteRelativeUrl', () => {
    const ref = noteRelativeRef('notes/work/Review.md', 'attachments/n1/abc-plan.pdf')

    expect(resolvedPath(ref, 'notes/work/Review.md', '/Users/me/vault')).toBe(
      'memry-file://local/Users/me/vault/attachments/n1/abc-plan.pdf'
    )
  })
})
