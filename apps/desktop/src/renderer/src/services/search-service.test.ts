import { describe, it, expect, beforeEach, vi } from 'vitest'

const commands = vi.hoisted(() => ({
  searchQuery: vi.fn(),
  searchQuick: vi.fn(),
  searchGetStats: vi.fn(),
  searchGetReasons: vi.fn(),
  searchAddReason: vi.fn(),
  searchClearReasons: vi.fn(),
  searchGetAllTags: vi.fn(),
  vaultReindex: vi.fn()
}))

vi.mock('../../../generated/bindings', () => ({ commands }))

import { highlightTerms, searchService, stripMarkTags } from './search-service'

describe('searchService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('asks a quick search for every file type when none is given', async () => {
    commands.searchQuick.mockResolvedValue({ results: [], queryTimeMs: 1 })
    await searchService.quick('road')
    expect(commands.searchQuick).toHaveBeenCalledWith('road', null)
    await searchService.quick('road', ['markdown'])
    expect(commands.searchQuick).toHaveBeenLastCalledWith('road', ['markdown'])
  })

  it('answers a cleared list as the palette expects it', async () => {
    commands.searchClearReasons.mockResolvedValue(null)
    await expect(searchService.clearReasons()).resolves.toEqual({ cleared: true })
  })

  it('reads every tag through the command', async () => {
    commands.searchGetAllTags.mockResolvedValue(['Errand', 'Work', 'later'])
    await expect(searchService.getAllTags()).resolves.toEqual(['Errand', 'Work', 'later'])
  })

  it('starts a rebuild over the vault reindex and answers as Electron does', async () => {
    commands.vaultReindex.mockResolvedValue(null)
    await expect(searchService.rebuildIndex()).resolves.toEqual({ started: true })
    expect(commands.vaultReindex).toHaveBeenCalledTimes(1)

    commands.vaultReindex.mockRejectedValue({
      kind: 'not_found',
      code: 'no_vault_open',
      message: 'No vault is open'
    })
    await expect(searchService.rebuildIndex()).resolves.toEqual({
      started: false,
      error: 'Rebuild failed'
    })
  })

  it('lets a refused command reach the caller', async () => {
    const refused = { kind: 'invalid', code: 'invalid', message: 'invalid limit' }
    commands.searchQuery.mockRejectedValue(refused)
    await expect(searchService.query({ text: 'x', limit: 0 })).rejects.toEqual(refused)
  })
})

describe('stripMarkTags', () => {
  it('removes <mark> and </mark> tags', () => {
    expect(stripMarkTags('<mark>hello</mark> world')).toBe('hello world')
  })

  it('handles multiple mark tags', () => {
    expect(stripMarkTags('<mark>a</mark> and <mark>b</mark>')).toBe('a and b')
  })

  it('is case-insensitive', () => {
    expect(stripMarkTags('<MARK>test</MARK>')).toBe('test')
  })

  it('returns unchanged text with no mark tags', () => {
    expect(stripMarkTags('plain text')).toBe('plain text')
  })

  it('handles empty string', () => {
    expect(stripMarkTags('')).toBe('')
  })
})

describe('highlightTerms', () => {
  it('splits text into highlighted and non-highlighted segments', () => {
    // #given
    const text = 'hello world hello'
    const query = 'hello'

    // #when
    const segments = highlightTerms(text, query)

    // #then
    const highlighted = segments.filter((s) => s.highlight)
    expect(highlighted.length).toBeGreaterThanOrEqual(1)
    expect(highlighted[0].text.toLowerCase()).toBe('hello')
  })

  it('returns single non-highlighted segment for empty query', () => {
    const segments = highlightTerms('some text', '')
    expect(segments).toEqual([{ text: 'some text', highlight: false }])
  })

  it('returns single non-highlighted segment for whitespace query', () => {
    const segments = highlightTerms('some text', '   ')
    expect(segments).toEqual([{ text: 'some text', highlight: false }])
  })

  it('handles case-insensitive matching', () => {
    const segments = highlightTerms('Hello World', 'hello')
    const highlighted = segments.filter((s) => s.highlight)
    expect(highlighted.length).toBe(1)
    expect(highlighted[0].text).toBe('Hello')
  })

  it('highlights multiple different terms', () => {
    const segments = highlightTerms('the quick brown fox', 'quick fox')
    const highlighted = segments.filter((s) => s.highlight)
    expect(highlighted).toHaveLength(2)
  })

  it('handles text with no matches', () => {
    const segments = highlightTerms('hello world', 'xyz')
    const highlighted = segments.filter((s) => s.highlight)
    expect(highlighted).toHaveLength(0)
  })

  it('escapes regex special characters in query', () => {
    const segments = highlightTerms('price is $100', '$100')
    expect(segments.some((s) => s.highlight && s.text === '$100')).toBe(true)
  })

  it('escapes all regex metacharacters cleanly', () => {
    const query = '$100.50 (USD) [test]+*?^|\\{}'
    const text = `Total: ${query} due`
    const segments = highlightTerms(text, query)
    expect(segments).toEqual([
      { text: 'Total: ', highlight: false },
      { text: '$100.50', highlight: true },
      { text: ' ', highlight: false },
      { text: '(USD)', highlight: true },
      { text: ' ', highlight: false },
      { text: '[test]+*?^|\\{}', highlight: true },
      { text: ' due', highlight: false }
    ])
  })

  it('preserves query term order for overlapping prefixes', () => {
    expect(highlightTerms('ab', 'a ab')).toEqual([
      { text: 'a', highlight: true },
      { text: 'b', highlight: false }
    ])
    expect(highlightTerms('ab', 'ab a')).toEqual([{ text: 'ab', highlight: true }])
    expect(highlightTerms('aab', 'a ab')).toEqual([
      { text: 'a', highlight: true },
      { text: 'a', highlight: true },
      { text: 'b', highlight: false }
    ])
  })

  it('handles adjacent matches, duplicate query terms, and empty text', () => {
    expect(highlightTerms('fooBar', 'foo bar')).toEqual([
      { text: 'foo', highlight: true },
      { text: 'Bar', highlight: true }
    ])
    expect(highlightTerms('foo foo', 'foo foo')).toEqual([
      { text: 'foo', highlight: true },
      { text: ' ', highlight: false },
      { text: 'foo', highlight: true }
    ])
    expect(highlightTerms('', '')).toEqual([{ text: '', highlight: false }])
    expect(highlightTerms('', 'hello')).toEqual([])
  })

  it('handles Unicode and case folding consistently across repeated cached calls', () => {
    const text = 'Café résumé ÜBER ß'
    const query = 'CAFÉ über ß'
    const expected = [
      { text: 'Café', highlight: true },
      { text: ' résumé ', highlight: false },
      { text: 'ÜBER', highlight: true },
      { text: ' ', highlight: false },
      { text: 'ß', highlight: true }
    ]
    expect(highlightTerms(text, query)).toEqual(expected)
    expect(highlightTerms(text, query)).toEqual(expected)

    // Exceed the bounded pattern cache size and verify eviction keeps results accurate.
    for (let i = 0; i < 40; i++) {
      const token = `term${i}`
      expect(highlightTerms(`prefix ${token} suffix`, token)).toEqual([
        { text: 'prefix ', highlight: false },
        { text: token, highlight: true },
        { text: ' suffix', highlight: false }
      ])
    }
    expect(highlightTerms(text, query)).toEqual(expected)
  })
})
