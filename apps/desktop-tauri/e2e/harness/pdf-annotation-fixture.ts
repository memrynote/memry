// Unlike minimalPdfBytes(), this fixture has real text to select. Keep the same quote
// twice on page 1 and again on page 14 so a first-match jump fails the geometry check.
export const PDF_QUOTE = 'copper meadow'
export const TARGET_LINE = `Target: ${PDF_QUOTE} near the river.`

const PAGE_COUNT = 14

function stream(dictionary: string, data: string): string {
  return `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`
}

function content(page: number): string {
  if (page === 2) return 'q 160 0 0 80 30 300 cm /Scan Do Q'
  const lines =
    page === 1
      ? [
          `Before: ${PDF_QUOTE} past the gate.`,
          TARGET_LINE,
          'First line crosses',
          'into the next line.'
        ]
      : page === PAGE_COUNT
        ? [`Last: ${PDF_QUOTE} before dusk.`]
        : [`Reference page ${page}`]
  return `BT /F1 12 Tf 30 430 Td 24 TL ${lines.map((line) => `(${line}) Tj`).join(' T* ')} ET`
}

/**
 * 14 pages so the first page unmounts on a long jump. Page 2 is a raster scan with
 * no text layer. Page 3 exposes code that assumes a zero crop origin or no rotation.
 * All streams are ASCII, hence string length equals the encoded byte count.
 */
export function annotationPdfBytes(): Buffer {
  // Each page has two objects, starting at 5: the page, then its content stream.
  const kids = Array.from({ length: PAGE_COUNT }, (_, index) => `${5 + 2 * index} 0 R`)
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${PAGE_COUNT} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    stream(
      '/Type /XObject /Subtype /Image /Width 16 /Height 8 /ColorSpace /DeviceGray ' +
        '/BitsPerComponent 1 /Filter /ASCIIHexDecode',
      'FFFF8F818FDF8F818FDF8FDF8F81FFFF>'
    )
  ]
  for (let page = 1; page <= PAGE_COUNT; page++) {
    const resource = page === 2 ? '/XObject << /Scan 4 0 R >>' : '/Font << /F1 3 0 R >>'
    const crop = page === 3 ? '/CropBox [10 20 340 465] /Rotate 90 ' : ''
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 480] ${crop}` +
        `/Resources << ${resource} >> /Contents ${objects.length + 2} 0 R >>`,
      stream('', content(page))
    )
  }
  let body = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f ']
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(body.length).padStart(10, '0')} 00000 n `)
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const start = body.length
  body += `xref\n0 ${offsets.length}\n${offsets.join('\n')}\n`
  body += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
  return Buffer.from(body, 'ascii')
}
