// #4391 Part 1. Seed external rich HTML through AppKit and paste via WKWebView's own
// command: no JS ClipboardEvent is constructed and no page clipboard data is overwritten.
import { spawnSync } from 'node:child_process'
import type { BlockNoteEditor } from '@blocknote/core'
import { invokeTest } from '../../harness/invoke-test'
import { NOTE_EDITOR, createNote, openFromSidebar, vaultOpen } from '../../harness/notes'
import { withOsClipboard } from '../../harness/os-clipboard'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { tableLines, vaultBody } from '../../harness/table'
import { restart } from '../../harness/tauri-lifecycle'
import { expect, test } from '../../harness/test'

const WAIT = { timeout: 30_000 }
const CONVERTED = '<span class="Apple-converted-space">&nbsp;</span>'
const HTML =
  '<p>' +
  CONVERTED +
  'Start' +
  CONVERTED +
  '<strong>bold</strong>' +
  CONVERTED +
  'normal; repeat' +
  CONVERTED.repeat(2) +
  'gap; keep 10&nbsp;kg; edge' +
  CONVERTED +
  '</p>'
const HTML_PLAIN = 'Native clipboard fallback sentinel'
const PLAIN = 'keep 20\u00a0kg'
// Converted repeated spaces and paragraph-edge spaces follow normal HTML collapsing/trimming.
// The unmarked NBSP in "10 kg" is still non-breaking.
const RICH_TEXT = 'Start bold normal; repeat gap; keep 10\u00a0kg; edge'
const RICH_MARKDOWN = RICH_TEXT.replace('bold', '**bold**')

const WRITE_HTML = `function run([html, text]) {
  ObjC.import('AppKit')
  const item = $.NSPasteboardItem.alloc.init
  if (!item.setStringForType($(html), $.NSPasteboardTypeHTML) ||
      !item.setStringForType($(text), $.NSPasteboardTypeString)) {
    throw new Error('Cannot prepare the synthetic HTML pasteboard item')
  }
  const board = $.NSPasteboard.generalPasteboard
  board.clearContents
  if (!board.writeObjects($.NSArray.arrayWithObject(item))) {
    throw new Error('Cannot write the synthetic HTML pasteboard item')
  }
  return 'written'
}`

/** The app's existing native test writer is plain-text only. Write just this fixed fixture. */
function writeNativeHtml(): void {
  const result = spawnSync(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', WRITE_HTML, HTML, HTML_PLAIN],
    { encoding: 'utf8', timeout: 15_000 }
  )
  if (result.error) throw result.error
  if (result.status !== 0 || result.stdout.trim() !== 'written') {
    throw new Error(`AppKit could not seed the test pasteboard: ${result.stderr.trim()}`)
  }
}

interface PasteObservation {
  trusted: boolean
  html: boolean
  convertedNbsp: number
  intentionalHtmlNbsp: boolean
  expectedPlain: boolean
}

type PasteWindow = Window & {
  __webkitSpacePaste?: PasteObservation
  __memryActiveEditor?: Pick<BlockNoteEditor, 'prosemirrorView'>
}

/** Check the actual event before the normal app paste pipeline reads it. Store no clipboard text. */
async function observePaste(page: Page, expectedPlain: string): Promise<void> {
  await page.evaluate((expected: string) => {
    const state = window as PasteWindow
    delete state.__webkitSpacePaste
    window.addEventListener(
      'paste',
      (event) => {
        const clipboard = event.clipboardData
        const html = clipboard?.getData('text/html') ?? ''
        const fragment = document.createElement('template')
        fragment.innerHTML = html
        const marked = [...fragment.content.querySelectorAll('span.Apple-converted-space')]
        state.__webkitSpacePaste = {
          trusted: event.isTrusted,
          html: html.length > 0,
          convertedNbsp: marked.reduce(
            (total, span) => total + (span.textContent?.match(/\u00a0/g)?.length ?? 0),
            0
          ),
          intentionalHtmlNbsp: fragment.content.textContent?.includes('10\u00a0kg') ?? false,
          expectedPlain: clipboard?.getData('text/plain') === expected
        }
      },
      { capture: true, once: true }
    )
  }, expectedPlain)
}

const observed = (page: Page) =>
  page.evaluate(() => (window as PasteWindow).__webkitSpacePaste ?? null)

async function caretAtEnd(target: Locator, seed: string): Promise<void> {
  await target.click()
  await target.evaluate((element: HTMLElement, text: string) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent === text) {
        window.getSelection()?.collapse(node, text.length)
        return
      }
    }
    throw new Error(`Missing paste target: ${text}`)
  }, seed)

  // WKWebView updates the DOM caret before ProseMirror reads the selection.
  await expect
    .poll(
      () =>
        target.evaluate((element: HTMLElement) => {
          const dom = window.getSelection()
          const anchor = dom?.anchorNode
          const selection = (window as PasteWindow).__memryActiveEditor?.prosemirrorView.state
            .selection
          return {
            focused: document.activeElement?.contains(element),
            domText:
              dom?.isCollapsed && anchor && element.contains(anchor) ? anchor.nodeValue : null,
            domOffset: dom?.anchorOffset,
            editorText: selection?.empty ? selection.$from.parent.textContent : null,
            editorOffset: selection?.$from.parentOffset
          }
        }),
      WAIT
    )
    .toEqual({
      focused: true,
      domText: seed,
      domOffset: seed.length,
      editorText: seed,
      editorOffset: seed.length
    })
}

const exactText = (target: Locator, expected: string) =>
  expect.poll(() => target.evaluate((element) => element.textContent ?? ''), WAIT).toBe(expected)

test('macOS WebKit clipboard saves HTML spaces without changing intentional NBSPs', async ({
  app,
  page,
  testVaultPath
}) => {
  test.skip(
    process.platform !== 'darwin' || process.env.CI !== 'true',
    'requires a disposable macOS CI pasteboard and WKWebView'
  )
  test.setTimeout(240_000)
  await vaultOpen(page)
  const paragraphPrefix = 'Paragraph seed'
  const plainPrefix = 'Plain seed'
  const cellPrefix = 'Cell seed'
  const note = await createNote(page, {
    title: 'WebKit pasteboard spaces',
    content: [
      paragraphPrefix,
      '',
      plainPrefix,
      '',
      '| Mode | Value |',
      '| --- | --- |',
      `| Copy | ${cellPrefix} |`,
      '| Keep | Unchanged |'
    ].join('\n')
  })
  const editor = page.locator(`[data-pane-active="true"] ${NOTE_EDITOR}`)
  const paragraph = editor.locator('p').filter({ hasText: paragraphPrefix })
  const plain = editor.locator('p').filter({ hasText: plainPrefix })
  const cell = editor.locator('td').filter({ hasText: cellPrefix })
  const untouched = editor.locator('td').filter({ hasText: 'Unchanged' })
  await openFromSidebar(page, note)
  await expect(cell).toBeVisible(WAIT)

  await withOsClipboard(async () => {
    for (const [target, prefix] of [
      [paragraph, paragraphPrefix],
      [cell, cellPrefix]
    ] as const) {
      await caretAtEnd(target, prefix)
      await observePaste(page, HTML_PLAIN)
      writeNativeHtml()
      await invokeTest(app, 'e2e_webview_paste')
      await expect
        .poll(() => observed(page), WAIT)
        .toMatchObject({
          trusted: true,
          html: true,
          convertedNbsp: 6,
          intentionalHtmlNbsp: true
        })
      await exactText(target, prefix + RICH_TEXT)
    }

    await caretAtEnd(plain, plainPrefix)
    await observePaste(page, PLAIN)
    await invokeTest(app, 'e2e_clipboard_write', { text: PLAIN })
    await invokeTest(app, 'e2e_webview_paste')
    await expect
      .poll(() => observed(page), WAIT)
      .toEqual({
        trusted: true,
        html: false,
        convertedNbsp: 0,
        intentionalHtmlNbsp: false,
        expectedPlain: true
      })
    await exactText(plain, plainPrefix + PLAIN)
  })

  expect(await invokeTest<boolean>(app, 'e2e_request_flush', { label: 'main' })).toBe(true)
  const body = () => vaultBody(testVaultPath, note.path).replace(/&nbsp;|&#160;|&#xa0;/gi, '\u00a0')
  await expect
    .poll(
      () =>
        body()
          .split(/\r?\n/)
          .includes(paragraphPrefix + RICH_MARKDOWN),
      WAIT
    )
    .toBe(true)
  expect(body().split(/\r?\n/)).toContain(plainPrefix + PLAIN)
  expect(tableLines(body())).toHaveLength(4)
  expect(tableLines(body())[2]).toContain(cellPrefix + RICH_MARKDOWN)
  expect(tableLines(body())[3]).toContain('Unchanged')
  expect(body().match(/\u00a0/g)).toHaveLength(3)

  await restart(app)
  await vaultOpen(page)
  await openFromSidebar(page, note)
  await exactText(paragraph, paragraphPrefix + RICH_TEXT)
  await exactText(cell, cellPrefix + RICH_TEXT)
  await exactText(plain, plainPrefix + PLAIN)
  await exactText(untouched, 'Unchanged')
  await expect(paragraph.locator('strong')).toHaveText('bold', WAIT)
  await expect(cell.locator('strong')).toHaveText('bold', WAIT)
})
