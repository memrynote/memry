import { describe, it, expect } from 'vitest'
import type { ArticleCapture } from '@memry/article-extract'
import {
  bytesToDataUrl,
  buildScreenshotDraft,
  encodeBase64,
  planStitch,
  toSelectionCapture
} from './capture-modes'

const base: ArticleCapture = {
  url: 'https://example.com/p',
  mode: 'article',
  contentMarkdown: '# Real markdown',
  excerpt: 'x',
  extractionStatus: 'full',
  properties: {
    title: 'Page',
    source: 'https://example.com/p',
    created: 'now'
  },
  tags: ['clippings']
}

describe('toSelectionCapture', () => {
  it('keeps defuddle markdown when present and marks the capture as a forced selection', () => {
    const c = toSelectionCapture(base, 'plain selected text', 'Page')
    expect(c.mode).toBe('selection')
    expect(c.force).toBe(true)
    expect(c.contentMarkdown).toBe('# Real markdown')
    expect(c.extractionStatus).toBe('full')
  })

  it('falls back to plain selection text when markdown is empty', () => {
    const c = toSelectionCapture({ ...base, contentMarkdown: '   ' }, 'plain selected text', 'Page')
    expect(c.contentMarkdown).toBe('plain selected text')
  })
})

describe('buildScreenshotDraft', () => {
  it('builds a forced screenshot capture with an empty body', () => {
    const c = buildScreenshotDraft(base, 'data:image/png;base64,AAAA')
    expect(c.mode).toBe('screenshot')
    expect(c.force).toBe(true)
    expect(c.contentMarkdown).toBe('')
    expect(c.screenshotDataUrl).toBe('data:image/png;base64,AAAA')
    expect(c.properties.title).toBe('Page')
  })
})

describe('planStitch', () => {
  it('returns a single bottom-clipped slice for a short page', () => {
    const p = planStitch({
      scrollHeight: 500,
      innerHeight: 800,
      innerWidth: 1000,
      dpr: 1,
      maxHeight: 15000
    })
    expect(p.slices).toEqual([{ scrollY: 0, drawY: 0 }])
    expect(p.height).toBe(500)
    expect(p.width).toBe(1000)
  })

  it('bottom-aligns the final slice on a non-multiple page', () => {
    const p = planStitch({
      scrollHeight: 2000,
      innerHeight: 800,
      innerWidth: 1000,
      dpr: 1,
      maxHeight: 15000
    })
    expect(p.slices.map((s) => s.scrollY)).toEqual([0, 800, 1200])
    expect(p.height).toBe(2000)
  })

  it('applies devicePixelRatio to canvas size and draw offsets', () => {
    const p = planStitch({
      scrollHeight: 1600,
      innerHeight: 800,
      innerWidth: 500,
      dpr: 2,
      maxHeight: 15000
    })
    expect(p.width).toBe(1000)
    expect(p.height).toBe(3200)
    expect(p.slices).toEqual([
      { scrollY: 0, drawY: 0 },
      { scrollY: 800, drawY: 1600 }
    ])
  })

  it('clamps total height to maxHeight', () => {
    const p = planStitch({
      scrollHeight: 99999,
      innerHeight: 800,
      innerWidth: 100,
      dpr: 1,
      maxHeight: 1600
    })
    expect(p.height).toBe(1600)
    expect(p.slices[p.slices.length - 1].scrollY).toBe(800)
  })

  it('returns a single slice without looping when innerHeight is 0', () => {
    const p = planStitch({
      scrollHeight: 2000,
      innerHeight: 0,
      innerWidth: 1000,
      dpr: 1,
      maxHeight: 15000
    })
    expect(p.slices).toEqual([{ scrollY: 0, drawY: 0 }])
    expect(p.height).toBe(2000)
    expect(p.width).toBe(1000)
  })
})

describe('encodeBase64 / bytesToDataUrl', () => {
  it('encodes bytes as a base64 data URL across MIME types', () => {
    expect(bytesToDataUrl(new Uint8Array([104, 105]), 'image/png')).toBe(
      'data:image/png;base64,aGk='
    )
    expect(bytesToDataUrl(new Uint8Array([37, 80, 68, 70, 45]), 'application/pdf')).toBe(
      'data:application/pdf;base64,JVBERi0='
    )
  })

  it('matches Buffer base64 byte-for-byte across all padding cases and edge lengths', () => {
    const lengths = [0, 1, 2, 3, 4, 5, 6, 255, 256, 257, 1023, 1024, 1025, 32767, 32768, 32769]
    for (const len of lengths) {
      const bytes = new Uint8Array(len)
      for (let i = 0; i < len; i++) bytes[i] = (i * 31 + 17) & 0xff
      const expected = Buffer.from(bytes).toString('base64')
      expect(encodeBase64(bytes)).toBe(expected)
      expect(bytesToDataUrl(bytes, 'application/octet-stream')).toBe(
        `data:application/octet-stream;base64,${expected}`
      )
    }
  })

  it('encodes every byte value 0..255 and respects non-zero subarray byteOffset', () => {
    const all = new Uint8Array(256)
    for (let i = 0; i < 256; i++) all[i] = i
    expect(encodeBase64(all)).toBe(Buffer.from(all).toString('base64'))

    const slice = all.subarray(7, 250)
    expect(encodeBase64(slice)).toBe(Buffer.from(slice).toString('base64'))
    expect(bytesToDataUrl(slice, 'application/pdf')).toBe(
      `data:application/pdf;base64,${Buffer.from(slice).toString('base64')}`
    )
  })

  it('encodes a 16 MiB PDF buffer without overflowing the call stack and matches Buffer', () => {
    const size = 16 * 1024 * 1024
    const buf = new Uint8Array(size)
    for (let i = 0; i < size; i++) buf[i] = (i * 73 + 11) & 0xff
    const expected = Buffer.from(buf).toString('base64')
    const actual = encodeBase64(buf)
    expect(actual.length).toBe(expected.length)
    expect(actual).toBe(expected)
    expect(bytesToDataUrl(buf, 'application/pdf')).toBe(`data:application/pdf;base64,${expected}`)
  })
})
