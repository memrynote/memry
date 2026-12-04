import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as PromisesModule from 'fs/promises'

// The seam: right after the outside-vault check resolves the requested file,
// the file is swapped for a link to a file outside the vault, before it is read.
const race = vi.hoisted(() => ({ target: '', swap: (): void => {} }))

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof PromisesModule>()
  const realpath = async (probe: string): Promise<string> => {
    const real = await actual.realpath(probe)
    if (race.target !== '' && probe === race.target) {
      race.target = ''
      race.swap()
    }
    return real
  }
  return { ...actual, default: { ...actual, realpath }, realpath }
})

vi.mock('../telemetry/diagnostics', () => ({ trackMainLog: () => undefined }))

import { resolveNoteRelativeUrl } from '../../renderer/src/lib/resolve-note-relative-url'
import { referencedVaultFiles } from '../sync/attachment-files'
import { serveMemryFile } from './memry-file-protocol'
import { toMemryFileUrl } from './paths'

const isWindows = process.platform === 'win32'

describe('memry-file:// (#3112)', () => {
  let vault: string
  let userData: string
  let outside: string
  let secret: string

  const get = (file: string, headers: HeadersInit = {}): Promise<Response> =>
    serveMemryFile(new Request(toMemryFileUrl(file), { headers }), userData, [vault, null])

  const text = async (response: Response): Promise<string> =>
    Buffer.from(await response.arrayBuffer()).toString('latin1')

  function write(relative: string, content: string): string {
    const file = path.join(vault, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    return file
  }

  beforeEach(() => {
    vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memry-file-vault-')))
    userData = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memry-file-userdata-')))
    outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memry-file-outside-')))
    secret = path.join(outside, 'private.pdf')
    fs.writeFileSync(secret, 'outside secret bytes')
  })

  afterEach(() => {
    race.target = ''
    for (const dir of [vault, userData, outside]) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('serves an inside file whole and in ranges', async () => {
    const file = write('attachments/n1/doc.pdf', '%PDF-0123456789')

    const whole = await get(file)
    expect(whole.status).toBe(200)
    expect(await text(whole)).toBe('%PDF-0123456789')

    const range = await get(file, { Range: 'bytes=5-8' })
    expect(range.status).toBe(206)
    expect(range.headers.get('Content-Range')).toBe('bytes 5-8/15')
    expect(await text(range)).toBe('0123')

    const tail = await get(file, { Range: 'bytes=11-' })
    expect(tail.headers.get('Content-Range')).toBe('bytes 11-14/15')
    expect(await text(tail)).toBe('6789')
  })

  it('answers 416 for a range that starts past the end', async () => {
    const file = write('attachments/n1/short.pdf', '0123456789')
    const response = await get(file, { Range: 'bytes=20-' })
    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */10')
  })

  it('serves a userData file', async () => {
    const file = path.join(userData, 'thumb.png')
    fs.writeFileSync(file, 'png bytes')
    const response = await get(file)
    expect(response.status).toBe(200)
    expect(await text(response)).toBe('png bytes')
  })

  it('serves a path from another device and a renamed attachment', async () => {
    write('attachments/n1/abc123-photo.png', 'png bytes')

    const remapped = await get('/Users/other/vault/attachments/n1/abc123-photo.png')
    expect(await text(remapped)).toBe('png bytes')

    const healed = await get(path.join(vault, 'attachments/n1/abc123-old-name.png'))
    expect(await text(healed)).toBe('png bytes')
  })

  it('refuses a path outside every root', async () => {
    expect((await get(secret)).status).toBe(403)
  })

  it('serves an attached html file as plain text', async () => {
    const file = write('attachments/n1/page.html', '<script>alert(1)</script>')
    const response = await get(file)
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })

  it('answers 404 when the path cannot be read as a file', async () => {
    fs.mkdirSync(path.join(vault, 'attachments/n1/folder.pdf'), { recursive: true })
    expect(
      (await get(path.join(vault, 'attachments/n1/folder.pdf'), { Range: 'bytes=0-3' })).status
    ).toBe(404)
  })

  it('answers a missing image with the blank png and a missing pdf with 404', async () => {
    const png = await get(path.join(vault, 'attachments/n1/gone.png'))
    expect(png.status).toBe(200)
    expect(png.headers.get('Content-Type')).toBe('image/png')
    expect((await get(path.join(vault, 'attachments/n1/gone.pdf'))).status).toBe(404)
  })

  // The editor's url and the upload scanner name one file for a nested note's
  // shared-folder ref: beside the note when it is there, else the root's (#6703).
  describe('a nested note linking attachments/images/photo.png', () => {
    const NOTE = 'Projects/Deep/Nested.md'
    const REF = 'attachments/images/photo.png'

    const notePathOf = (id: string): string | undefined => (id === 'nested' ? NOTE : undefined)
    const serve = async (url: string): Promise<string> =>
      text(await serveMemryFile(new Request(url), userData, [vault], notePathOf))
    const rendered = (): Promise<string> =>
      serve(resolveNoteRelativeUrl(REF, NOTE, vault, 'nested'))
    const uploaded = (): string[] => referencedVaultFiles(`![p](${REF})`, vault, NOTE, 'nested')

    it('renders and uploads the root file when nothing is beside the note', async () => {
      const root = write(REF, 'root bytes')

      expect(await rendered()).toBe('root bytes')
      expect(uploaded()).toEqual([root])
    })

    it('renders and uploads the file beside the note over the root file', async () => {
      write(REF, 'root bytes')
      const beside = write(`Projects/Deep/${REF}`, 'beside bytes')

      expect(await rendered()).toBe('beside bytes')
      expect(uploaded()).toEqual([beside])
    })

    // The note path comes from the index by id, never from the URL: an id no
    // note has, a path posing as one included, serves the URL's own path.
    it.each(['ghost', '../../outside/Nested.md'])(
      'serves the url path for the unknown id %s',
      async (id) => {
        write(REF, 'root bytes')
        write(`Projects/Deep/${REF}`, 'beside bytes')
        const besidePath = toMemryFileUrl(path.join(vault, `Projects/Deep/${REF}`))
        const query = new URLSearchParams({ id, ref: '../../../../outside/private.pdf' })

        expect(await serve(`${besidePath}?${query}`)).toBe('beside bytes')
      }
    )
  })

  it.skipIf(isWindows)('refuses a vault file linked outside the vault', async () => {
    const link = path.join(vault, 'attachments/n1/photo.pdf')
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(secret, link)

    for (const headers of [{}, { Range: 'bytes=0-6' }] as HeadersInit[]) {
      const response = await get(link, headers)
      expect(response.status).toBe(403)
      expect(await text(response)).not.toContain('outside')
    }
  })

  it.skipIf(isWindows)('refuses a file swapped for an outside link after the check', async () => {
    for (const headers of [{}, { Range: 'bytes=0-6' }] as HeadersInit[]) {
      const file = write('attachments/n1/scan.pdf', '%PDF-inside')
      race.target = file
      race.swap = () => {
        fs.rmSync(file)
        fs.symlinkSync(secret, file)
      }
      const response = await get(file, headers)
      expect(response.status).toBe(403)
      expect(await text(response)).not.toContain('outside')
      fs.rmSync(file)
    }
  })
})
