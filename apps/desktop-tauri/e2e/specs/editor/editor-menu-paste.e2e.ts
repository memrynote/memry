// The note editor menu's Paste with a file copied in Explorer, Finder or a Linux file manager
// (#7199). The page's async clipboard API cannot read a file list, so the menu runs the webview's
// own paste command (`shell_paste`), and the paste event carries the file as Cmd/Ctrl+V does.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { createNote, openFromSidebar, vaultOpen, NOTE_EDITOR } from '../../harness/notes'
import { invokeTest } from '../../harness/invoke-test'
import { withOsClipboard } from '../../harness/os-clipboard'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

/** A 4x4 red PNG. */
function redPng(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (bytes: Buffer): number => {
    let c = 0xffffffff
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([length, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(4, 0)
  header.writeUInt32BE(4, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.from([0, ...Array.from({ length: 4 }, () => [255, 0, 0]).flat()])
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat([row, row, row, row]))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

interface EditorBlock {
  type: string
  props?: { url?: string }
}

const imageUrls = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (
      window as unknown as { __memryActiveEditor: { document: EditorBlock[] } }
    ).__memryActiveEditor.document
      .filter((block) => block.type === 'image')
      .map((block) => block.props?.url ?? '')
  )

test('the editor menu Paste pastes a file copied in the file manager as an image', async ({
  app,
  page
}) => {
  // WebKitGTK hands the page no file for a copied file list: with `text/uri-list` on the
  // clipboard, a real Ctrl+V in WebKitGTK 2.52.6 fires a paste whose types are
  // `["text/uri-list"]`, with no files and an empty `getData` (#7199). The menu's native paste
  // gets what Ctrl+V gets, so Linux has no file to paste either way.
  test.skip(process.platform === 'linux', 'WebKitGTK passes no copied file to a paste')
  await vaultOpen(page)
  const note = await createNote(page, {
    title: `Menu paste ${Date.now().toString(36)}`,
    content: 'First line',
    folder: 'notes'
  })
  await openFromSidebar(page, note)
  await expect(page.locator(NOTE_EDITOR).first()).toContainText('First line')
  const png = join(mkdtempSync(join(tmpdir(), 'memry-menu-paste-')), 'red.png')
  writeFileSync(png, redPng())

  await withOsClipboard(async () => {
    await invokeTest(app, 'e2e_clipboard_write_files', { paths: [png] })
    await page
      .locator(`${NOTE_EDITOR} [data-content-type="paragraph"]`)
      .last()
      .click({ button: 'right' })
    await page
      .getByRole('menuitem', { name: /^Paste/ })
      .first()
      .click()
    await expect
      .poll(async () => (await imageUrls(page)).map((url) => url.endsWith('red.png')))
      .toEqual([true])
  })
})
