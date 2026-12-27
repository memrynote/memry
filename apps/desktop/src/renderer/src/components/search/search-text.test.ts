import { describe, expect, it } from 'vitest'
import { findOffsets } from '@/lib/find-text'
import { findOccurrences, matchLines, occurrenceSnippet, plainLines } from './search-text'

function referenceStripHtml(line: string): string {
  let out = ''
  let cursor = 0
  while (cursor < line.length) {
    const open = line.indexOf('<', cursor)
    if (open === -1) {
      out += line.slice(cursor)
      break
    }
    const close = line.indexOf('>', open + 1)
    if (close === -1) {
      out += line.slice(cursor)
      break
    }
    if (close === open + 1) {
      out += line.slice(cursor, close + 1)
      cursor = close + 1
      continue
    }
    out += line.slice(cursor, open)
    cursor = close + 1
  }
  return out
}

function referencePlainLine(line: string): string {
  const withoutMarkdown = line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S)/g, '$1$2')
    .replace(/(\S)[*_](\s|$)/g, '$1$2')
  return referenceStripHtml(withoutMarkdown).trim()
}

function referenceFindOccurrences(markdown: string, query: string) {
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n?/, '')
  const lines: string[] = []
  for (const raw of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) continue
    const line = referencePlainLine(raw)
    if (line) lines.push(line)
  }
  const needle = query.trim()
  const hits = lines.flatMap((text, line) =>
    findOffsets(text, needle).map((start) => ({ line, start }))
  )
  return { lines, hits }
}

describe('findOccurrences', () => {
  it('lists every hit in document order, several per line', () => {
    const md = '# Kedi\n\nKedi ve kedi.\n\nBaşka bir satır.\n\nSon kedi.'
    const { hits } = findOccurrences(md, 'kedi')
    expect(hits.map((h) => [h.line, h.start])).toEqual([
      [0, 0],
      [1, 0],
      [1, 8],
      [3, 4]
    ])
  })

  it('counts a hit inside a code block, which the editor renders and the find bar matches', () => {
    const md = 'kedi\n\n```js\nconst kedi = 1\n```\n'
    expect(findOccurrences(md, 'kedi').hits).toHaveLength(2)
  })

  it('does not count markdown syntax or the code fence language', () => {
    const md = '**kedi** [[Kedi]] [x](http://kedi.example)\n\n```kedi\nx\n```'
    const { hits, lines } = findOccurrences(md, 'kedi')
    expect(lines[hits[0].line]).toBe('kedi Kedi x')
    expect(hits).toHaveLength(2)
  })

  it('returns no hits for a blank query', () => {
    expect(findOccurrences('kedi', '  ').hits).toEqual([])
  })

  it('matches queries bridged across inline markdown syntax with exact offsets and neighbor context', () => {
    const md = [
      '---',
      'title: kedi in frontmatter ignored',
      '---',
      '![only image collapses to empty](http://example.com/a.png)',
      '- [x] ',
      '<div></div>',
      'Line before bridged hit',
      '**ke**di and ke`di` and ~~ke~~di and <b>ke</b>di and [[Page|ke]]di and [ke](http://x)di',
      'Line after bridged hit',
      'aaaa overlapping'
    ].join('\n')

    for (const q of ['kedi', 'aa', 'page', 'frontmatter']) {
      const expected = referenceFindOccurrences(md, q)
      const actual = findOccurrences(md, q)
      expect(actual.hits).toEqual(expected.hits)
      for (const hit of expected.hits) {
        expect(occurrenceSnippet(actual.lines, hit, q)).toEqual(
          occurrenceSnippet(expected.lines, hit, q)
        )
        expect([
          actual.lines[hit.line - 1],
          actual.lines[hit.line],
          actual.lines[hit.line + 1]
        ]).toEqual([
          expected.lines[hit.line - 1],
          expected.lines[hit.line],
          expected.lines[hit.line + 1]
        ])
      }
    }
  })

  it('handles Unicode case folding, diacritics, Greek final sigma, and regex metacharacters identically to the reference', () => {
    const md = [
      'İstanbul ve café naïve résumé',
      'ΟΔΥΣ**Σ**Α και ΟΔΥΣΣΕΥΣ',
      'price ($100.00) [a+b]* foo?bar^baz$ a\\b',
      '~~~ts',
      'const re = /($100.00)/',
      '~~~'
    ].join('\n')

    const queries = [
      'i\u0307stanbul',
      'café',
      'RÉSUMÉ',
      'οδυσσα',
      'σ',
      'ς',
      '($100.00)',
      '[a+b]*',
      'foo?bar^baz$',
      'a\\b'
    ]
    for (const q of queries) {
      const expected = referenceFindOccurrences(md, q)
      const actual = findOccurrences(md, q)
      expect(actual.hits).toEqual(expected.hits)
      for (const hit of expected.hits) {
        expect(occurrenceSnippet(actual.lines, hit, q)).toEqual(
          occurrenceSnippet(expected.lines, hit, q)
        )
      }
    }
  })

  it('matches reference output on a 100KB note with sparse hits and empty-collapsing markdown lines', () => {
    const rows: string[] = ['---', 'title: Big', '---']
    for (let i = 0; i < 1200; i++) {
      if (i % 100 === 0) rows.push(`![img-${i}](https://example.com/${i}.png)`)
      else if (i === 555) rows.push('Before target **bold** line')
      else if (i === 556) rows.push('## Finding **quant**um and quantum in [docs](https://ex.com)')
      else if (i === 557) rows.push('After target [[Wiki|Alias]] line')
      else rows.push(`- **Row ${i}** plain engineering note text [link](https://ex.com/${i})`)
    }
    const md = rows.join('\n')
    const expected = referenceFindOccurrences(md, 'quantum')
    const actual = findOccurrences(md, 'quantum')

    expect(actual.hits).toEqual(expected.hits)
    expect(actual.hits).toHaveLength(2)
    for (const hit of expected.hits) {
      expect(actual.lines[hit.line]).toBe(expected.lines[hit.line])
      expect(actual.lines[hit.line - 1]).toBe(expected.lines[hit.line - 1])
      expect(actual.lines[hit.line + 1]).toBe(expected.lines[hit.line + 1])
    }
  })
})

describe('plainLines and matchLines', () => {
  it('strips frontmatter, fenced code blocks, and inline markdown while matching multi-term lines', () => {
    const md =
      '---\na: 1\n---\n# Title\n```js\nconst alpha = 1\n```\nFirst **alpha** line\nSecond beta line\nThird alpha beta line'
    const lines = plainLines(md)
    expect(lines).toEqual([
      'Title',
      'First alpha line',
      'Second beta line',
      'Third alpha beta line'
    ])
    expect(matchLines(lines, 'alpha beta', 2)).toEqual({
      lines: ['First alpha line', 'Second beta line'],
      total: 3
    })
  })
})

describe('occurrenceSnippet', () => {
  it('splits a long line around the hit and marks the cut ends', () => {
    const line = `${'a'.repeat(50)} kedi ${'b'.repeat(100)}`
    const snippet = occurrenceSnippet([line], { line: 0, start: 51 }, 'kedi')
    expect(snippet.match).toBe('kedi')
    expect(snippet.before.startsWith('…')).toBe(true)
    expect(snippet.after.endsWith('…')).toBe(true)
  })

  it('keeps a short line whole', () => {
    expect(occurrenceSnippet(['bir kedi var'], { line: 0, start: 4 }, 'kedi')).toEqual({
      before: 'bir ',
      match: 'kedi',
      after: ' var'
    })
  })
})
