import { describe, it, expect, vi } from 'vitest'
import type { ArticleCapture } from '@memry/article-extract'
import { createContentMessageHandler, type ContentExtractor } from './content-handler'
import { contentExtractor } from './content-extractor'

const sampleCapture: ArticleCapture = {
  url: 'https://example.com/post',
  mode: 'article',
  contentMarkdown: '# Hello',
  excerpt: 'Hello',
  extractionStatus: 'full',
  properties: {
    title: 'Hello',
    source: 'https://example.com/post',
    created: '2026-06-17T00:00:00.000Z'
  },
  tags: ['clippings']
}

function makeFakeExtractor(): ContentExtractor {
  return {
    extractPage: vi.fn(() => ({ ok: true as const, capture: sampleCapture })),
    grabSelection: vi.fn(() => ({
      ok: true as const,
      capture: { ...sampleCapture, mode: 'selection' as const }
    }))
  }
}

describe('createContentMessageHandler', () => {
  it('stays lazy and does not load the extractor for metrics, scroll, or unknown messages', async () => {
    const loadExtractor = vi.fn(async () => makeFakeExtractor())
    const scrollTo = vi.fn()
    const win = {
      innerHeight: 900,
      innerWidth: 1440,
      devicePixelRatio: 2,
      scrollY: 120,
      location: { href: 'https://example.com/post' },
      scrollTo
    } as unknown as Window
    const doc = {
      documentElement: { scrollHeight: 3600 }
    } as unknown as Document

    const handle = createContentMessageHandler({ loadExtractor, win, doc })

    expect(await handle({ type: 'GET_PAGE_METRICS' })).toEqual({
      scrollHeight: 3600,
      innerHeight: 900,
      innerWidth: 1440,
      dpr: 2,
      scrollY: 120
    })
    expect(await handle({ type: 'SCROLL_TO', y: 400 })).toEqual({ ok: true })
    expect(scrollTo).toHaveBeenCalledWith(0, 400)
    expect(await handle({ type: 'UNKNOWN' } as never)).toEqual({
      ok: false,
      error: 'unknown-message'
    })
    expect(loadExtractor).not.toHaveBeenCalled()
  })

  it('loads the extractor once on first clip and reuses it for repeated and concurrent clips', async () => {
    const extractor = makeFakeExtractor()
    let resolveLoad!: (value: ContentExtractor) => void
    const loadExtractor = vi.fn(
      () =>
        new Promise<ContentExtractor>((resolve) => {
          resolveLoad = resolve
        })
    )
    const handle = createContentMessageHandler({ loadExtractor })

    const p1 = handle({ type: 'EXTRACT' })
    const p2 = handle({ type: 'EXTRACT' })
    expect(loadExtractor).toHaveBeenCalledTimes(1)

    resolveLoad(extractor)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual({ ok: true, capture: sampleCapture })
    expect(r2).toEqual({ ok: true, capture: sampleCapture })

    const r3 = await handle({ type: 'GRAB_SELECTION' })
    expect(r3).toEqual({ ok: true, capture: { ...sampleCapture, mode: 'selection' } })
    expect(loadExtractor).toHaveBeenCalledTimes(1)
  })

  it('returns { ok: false, error } when dynamic load fails and retries cleanly on the next clip', async () => {
    const extractor = makeFakeExtractor()
    const loadExtractor = vi
      .fn<() => Promise<ContentExtractor>>()
      .mockRejectedValueOnce(new Error('chunk-load-failed'))
      .mockResolvedValueOnce(extractor)
    const handle = createContentMessageHandler({ loadExtractor })

    const first = await handle({ type: 'EXTRACT' })
    expect(first).toEqual({ ok: false, error: 'Error: chunk-load-failed' })
    expect(loadExtractor).toHaveBeenCalledTimes(1)

    const second = await handle({ type: 'EXTRACT' })
    expect(second).toEqual({ ok: true, capture: sampleCapture })
    expect(loadExtractor).toHaveBeenCalledTimes(2)
  })

  it('catches hostile-page extractor throws without invalidating the loaded module', async () => {
    const extractor: ContentExtractor = {
      extractPage: vi
        .fn()
        .mockImplementationOnce(() => {
          throw new Error('hostile-dom')
        })
        .mockReturnValueOnce({ ok: true, capture: sampleCapture }),
      grabSelection: vi.fn(() => {
        throw new Error('hostile-selection')
      })
    }
    const loadExtractor = vi.fn(async () => extractor)
    const handle = createContentMessageHandler({ loadExtractor })

    expect(await handle({ type: 'EXTRACT' })).toEqual({ ok: false, error: 'Error: hostile-dom' })
    expect(await handle({ type: 'GRAB_SELECTION' })).toEqual({
      ok: false,
      error: 'Error: hostile-selection'
    })
    expect(await handle({ type: 'EXTRACT' })).toEqual({ ok: true, capture: sampleCapture })
    expect(loadExtractor).toHaveBeenCalledTimes(1)
  })

  it('integrates end-to-end with contentExtractor for article and selection extraction', async () => {
    document.title = 'Lazy clip test'
    document.body.innerHTML = `
      <article>
        <h1>Lazy clip test</h1>
        <p id="p1">${'MemryNote keeps every tab fast by loading the extractor only on demand. '.repeat(15)}</p>
      </article>`
    const handle = createContentMessageHandler({
      loadExtractor: async () => contentExtractor
    })

    const articleRes = await handle({ type: 'EXTRACT' })
    expect(articleRes).toMatchObject({
      ok: true,
      capture: {
        mode: 'article',
        properties: { title: 'Lazy clip test' },
        contentMarkdown: expect.stringContaining('loading the extractor only on demand')
      }
    })

    // Collapsed / empty selection returns no-selection cleanly.
    window.getSelection()?.removeAllRanges()
    expect(await handle({ type: 'GRAB_SELECTION' })).toEqual({ ok: false, error: 'no-selection' })

    // Selecting a range extracts a forced selection capture.
    const range = document.createRange()
    const para = document.getElementById('p1')!
    range.selectNodeContents(para)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    const selRes = await handle({ type: 'GRAB_SELECTION' })
    expect(selRes).toMatchObject({
      ok: true,
      capture: {
        mode: 'selection',
        force: true,
        contentMarkdown: expect.stringContaining('loading the extractor only on demand')
      }
    })
  })
})
