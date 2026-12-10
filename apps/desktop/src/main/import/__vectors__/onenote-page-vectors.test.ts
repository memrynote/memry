/**
 * OneNote page vectors (Step 32, #3549): runs the importer's DOM pass
 * (`../onenote/page-dom.ts`) over fixed inputs and records what it returns. The Rust port
 * (`crates/memry-desktop/src/import/onenote/page_dom.rs`) replays the file in
 * `crates/memry-desktop/tests/importer_onenote_pages.rs`.
 *
 * A `pages` case is one Graph `/pages/{id}/content?includeInkML=true` response taken through
 * `importPage`'s steps up to the markdown, with the downloads replaced by fixed answers: every
 * file attachment becomes the paragraph `{{file:<name>}}`, every Graph image is saved as
 * `memry-file://att/image <n>.<ext>` and every data image as `memry-file://att/<placeholder>.<ext>`.
 *
 * `MEMRY_WRITE_VECTORS=1` rewrites the committed file; without it the test fails when it
 * differs. The vectors freeze when the TypeScript is deleted: fix the Rust, not the vector.
 */
import * as fs from 'fs'
import * as path from 'path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import {
  extensionForMime,
  extractDataImages,
  preparePageHtml,
  splitPageContent
} from '@memry/importers/onenote'
import { encodeAttachmentUrl } from '../_shared/attachment-markdown'
import { htmlToMarkdown } from '../_shared/html-to-markdown'
import {
  collectFileAttachments,
  collectRemoteImages,
  convertCodeRuns,
  convertInternalLinks,
  convertMathToLatex,
  convertOneNoteTags,
  convertStyledElements,
  convertVideoEmbeds,
  isGraphResourceUrl,
  mergeCodeParagraphs,
  replaceWithParagraphText,
  sanitizeOcrText
} from '../onenote/page-dom'

const ROOT = path.resolve(__dirname, '../../../../../..')
const VECTOR_FILE = path.join(ROOT, 'packages/contracts/test-vectors/importers/onenote-pages.json')

const G = 'https://graph.microsoft.com/v1.0/me/onenote/resources'

const OCR = [
  'Hello, world!',
  'Merhaba dünya: [x](y) ğüşöç',
  'こんにちは世界 テスト',
  'a\n\nb\t c',
  'x'.repeat(49) + 'é',
  'y'.repeat(51),
  '😀 emoji (dropped) {}',
  '  '
]

const URLS = [
  `${G}/0-abc/$value`,
  'https://GRAPH.microsoft.com/x',
  'http://graph.microsoft.com/x',
  'https://graph.microsoft.com.evil.com/x',
  'https://evil.com/?graph.microsoft.com',
  'https://user@graph.microsoft.com/x',
  'https://graph.microsoft.com:8443/x',
  'graph.microsoft.com/x',
  '',
  'data:image/png;base64,AA'
]

const PAGES = [
  // Tags and to-dos.
  '<html><body><p data-tag="to-do">Buy milk</p><p data-tag="to-do:completed">Done</p>' +
    '<p data-tag="important,project-a">Note</p><p data-tag="to-do:priority:high">x</p>' +
    '<p data-tag="a:b, ,important">y</p><p data-tag="">z</p>' +
    '<ul><li data-tag="to-do">item</li><li data-tag="to-do:completed">done item</li></ul>' +
    '<p data-tag="to-do"></p></body></html>',
  // Links, videos, math.
  '<p><a href="onenote:https://d.docs.live.net/x#page-id={1}&end">My page</a> and ' +
    '<a href="https://example.com">web</a> <a href="OneNote:x"><b>bold</b> link</a></p>' +
    '<iframe src="https://www.youtube.com/embed/abc"/><iframe src="https://other.example/v/1"></iframe>' +
    '<iframe></iframe><p>Formula: <math display="block"><mfrac><mi>a</mi><mi>b</mi></mfrac></math> end</p>' +
    '<p><math><mi>x</mi><mi>y</mi></math></p>',
  // Code runs.
  '<p><span style="font-family:Consolas">const x = 1</span></p><br>' +
    '<p><span style="font-family:Consolas">const y = 2</span></p>' +
    '<p>Use <span style="font-family:Consolas;font-size:11pt">npm i</span> now</p>' +
    '<p><span style="font-family:Consolas">a</span><br><span style="font-family:Consolas">b</span><br></p>' +
    '<div style="font-family:Consolas">block div</div>' +
    '<p><span style="font-family:\'Consolas\'">quoted</span></p>' +
    '<p><span style="font:11pt Consolas">shorthand</span></p>' +
    '<p><span style="font-family:consolas">lower</span></p>',
  // Styled spans.
  '<p><span style="font-weight:bold">B</span> <span style="font-style: italic">I</span> ' +
    '<span style="text-decoration:line-through">S</span> <span style="background-color:yellow">H</span> ' +
    '<span style="background-color:#FFFFFF">W</span> <span style="font-weight:bold;background-color:lime">BH</span> ' +
    '<span style="color:red">plain</span></p><ul><li style="font-weight:bold">bold item</li></ul>' +
    '<p><a href="https://x.test" style="font-style:italic">it link</a></p>' +
    '<table><tr><td style="font-weight:bold">cell</td></tr></table>',
  // Attachments and images.
  `<p>Before<object data-attachment="Report.pdf" type="application/pdf" data="${G}/1/$value"></object>After</p>` +
    `<object data-attachment="evil.pdf" data="https://evil.com/a.pdf"><p>kept</p></object>` +
    `<object data="${G}/2/$value"/><p>tail</p>` +
    `<p><img src="${G}/3/$value" data-src-type="image/png" alt="OCR: [text] here" data-fullres-src="${G}/3f/$value" data-fullres-src-type="image/jpeg"></p>` +
    `<img src="https://elsewhere.com/i.png" alt="ext">` +
    `<img src="${G}/4/$value" alt="data:image/png;base64,xx">` +
    `<p><img alt="pasted [1]" src="data:image/png;base64,QUJD"></p>` +
    `<span><b><object data-attachment="deep.docx" data="${G}/5/$value"></object></b></span>`,
  // Multipart with ink.
  '--bnd\r\nContent-Type: text/html\r\n\r\n<html><head><title>T</title></head><body><p>Hand</p><p></p></body></html>\r\n' +
    '--bnd\r\nContent-Type: application/inkml+xml\r\n\r\n<inkml:ink><inkml:trace>0 0, 10 10</inkml:trace></inkml:ink>\r\n--bnd--',
  // Headings, lists, tables pass through the shared walker.
  '<h1>Title</h1><p>Para with <i>it</i></p><ol><li>one</li><li>two<ul><li>nested</li></ul></li></ol>' +
    '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>',
  // How cssstyle reads `fontFamily`: the last valid declaration wins.
  [
    'font-family:Consolas;font-family:Arial',
    'font-family:Arial;font:11pt Consolas',
    'font:bold 11pt/12pt Consolas, monospace',
    'font-family:Consolas !important',
    'font-family:Consolas,',
    'font-family:1Consolas',
    'font-family:Consolas 2',
    'font-family:Consolas;font-family:bad(((',
    'font: Consolas',
    'font-family:/*c*/Consolas',
    'FONT-FAMILY: "Consolas", monospace',
    'font:italic small-caps 700 12px Consolas',
    'font:12px / 2 Consolas',
    // The shorthand wins over any longhand; the first `!important` wins per property.
    'font:12px Arial;font-family:Consolas',
    'font:12px consolas;font-family:Consolas',
    'font-family:Consolas !important;font:12px Arial',
    'font-family:Consolas !important;font-family:Arial',
    'font-family:Arial !important;font-family:Consolas !important',
    'font-family:Arial;font-family:Consolas ! IMPORTANT;font-family:Mono',
    'font:12px Consolas !important;font:12px Arial',
    'font-family:Consolas !important, monospace',
    'font-family:Consolas;font:italic small-caps 12px Arial',
    'font:12px Consolas;font:normal small-caps 12px Arial',
    'Font:12px Consolas;font-family:Arial',
    // Numeric weights are any number from 1 to 1000.
    'font:950 11pt Consolas',
    'font:1 11pt Consolas',
    'font:450.5 11pt Consolas',
    'font:1e3 11pt Consolas',
    'font:1001 11pt Consolas',
    'font:.5 11pt Consolas',
    // White space after the slash only; CSS-wide and system-font keywords; exponent sizes.
    'font:12px/ 2 Consolas',
    'font:12px/ normal Consolas',
    'font:12px Consolas;font:12px/ 2 Arial',
    'font:12px Consolas;font:inherit',
    'font:12px Consolas;font:UNSET',
    'font:12px Consolas;font:revert',
    'font-family:Consolas;font:inherit',
    'font:12px Consolas;font:caption',
    'font-family:Consolas;font:status-bar',
    'font:1e1px Consolas',
    'font:1.2E1px Consolas',
    'font:12px/1e1 Consolas',
    'font:12px/-2 Consolas',
    'font:0e1 Consolas',
    'font:5.px Consolas'
  ]
    .map((style) => `<p><span style="${style}">${style}</span></p>`)
    .join(''),
  // Merged code paragraphs, blank text between them, and a non-code one breaking the chain.
  '<p><span style="font-family:Consolas">a</span></p>\n<br>\n<p><span style="font-family:Consolas">b</span></p><br><p><span style="font-family:Consolas">c</span></p><br><p>plain</p><br><p><span style="font-family:Consolas">d</span></p>',
  // Highlights, SVG cells, to-do lists and nested objects.
  '<p><span style="background-color:;background-color:red">h</span><span style="background-color: Transparent">t</span></p>' +
    '<svg><td style="font-weight:bold">svg cell</td></svg><p data-tag="to-do,to-do:completed,idea">both</p>' +
    `<object data-attachment="outer.pdf" data="${G}/6/$value"><object data-attachment="inner.pdf" data="${G}/7/$value"><b>in</b></object></object>`,
  // Formulas as jsdom serializes them: nbsp, a void element, an attribute with markup.
  '<p><math><mi>a\u00a0b</mi></math> <math><mtext>x<br>y</mtext></math> <math a="<b>&amp;"><mi>c</mi><mo>&lt;</mo></math> <svg><math><mi>s</mi></math></svg></p>',
  // Images: a full-resolution URL off Graph, an empty type, a video host in capitals.
  `<img src="${G}/8/$value" data-fullres-src="https://other.com/f.png"><img src="${G}/9/$value" data-src-type="">` +
    '<iframe src="https://YOUTU.BE/x"></iframe>',
  // Code paragraphs across a data image placeholder and an internal link.
  // Data images: two placed, one whose placeholder the page also uses as a plain src first.
  '<p><img src="data:image/png;base64,QUJD" alt="one"></p><p>t</p><img alt="b" src="data:image/jpeg;base64,/9j/">',
  '<img src="onenote-img-0" alt="first"><img src="data:image/png;base64,QUJD" alt="real">',
  '<p><a href="onenote:x"><img src="data:image/gif;base64,R0lG"></a></p>' +
    '<p><span style="font-family:Consolas">line1\nline2</span></p>',
  ''
]

function convertPage(raw: string) {
  const parts = splitPageContent(raw)
  const prepared = preparePageHtml(parts.html)
  const { html: withPlaceholders, images: dataImages } = extractDataImages(prepared.html)
  const body = new JSDOM(withPlaceholders).window.document.body

  const tags = convertOneNoteTags(body)
  convertInternalLinks(body)
  convertVideoEmbeds(body)
  convertMathToLatex(body)
  mergeCodeParagraphs(body)
  convertCodeRuns(body)
  convertStyledElements(body)

  const files = collectFileAttachments(body).map((ref) => {
    replaceWithParagraphText(ref.el, `{{file:${ref.originalName}}}`)
    return { originalName: ref.originalName, url: ref.url }
  })
  let imageIndex = 0
  const images = collectRemoteImages(body).map((ref) => {
    imageIndex++
    const ext = ref.mime ? extensionForMime(ref.mime) : 'png'
    ref.el.setAttribute('src', `memry-file://att/image ${imageIndex}.${ext}`)
    ref.el.setAttribute('alt', ref.alt || 'image')
    return { url: ref.url, mime: ref.mime, alt: ref.alt }
  })
  const placed = dataImages.map((image) => {
    const el = body.querySelector(`img[src="${image.placeholder}"]`)
    if (!el) return false
    el.setAttribute('src', `memry-file://att/${image.placeholder}.${extensionForMime(image.mime)}`)
    el.setAttribute('alt', sanitizeOcrText(el.getAttribute('alt') ?? '') || 'image')
    return true
  })

  const { markdown } = htmlToMarkdown(body, {
    image: (src, alt) =>
      src.startsWith('memry-file://') ? `![${alt}](${encodeAttachmentUrl(src)})` : undefined
  })
  return {
    html: parts.html,
    inkml: parts.inkml,
    prepared: prepared.html,
    dataImages,
    placed,
    tags,
    files,
    images,
    markdown
  }
}
function buildVectors() {
  return {
    sanitizeOcrText: OCR.map((input) => ({ input, output: sanitizeOcrText(input) })),
    isGraphResourceUrl: URLS.map((input) => ({ input, output: isGraphResourceUrl(input) })),
    pages: PAGES.map((input) => ({ input, output: convertPage(input) }))
  }
}

describe('OneNote page vectors', () => {
  it('match the committed file', () => {
    const json = `${JSON.stringify(buildVectors(), null, 2)}\n`
    if (process.env.MEMRY_WRITE_VECTORS === '1') {
      fs.mkdirSync(path.dirname(VECTOR_FILE), { recursive: true })
      fs.writeFileSync(VECTOR_FILE, json)
    }
    expect(fs.readFileSync(VECTOR_FILE, 'utf8')).toBe(json)
  })
})
