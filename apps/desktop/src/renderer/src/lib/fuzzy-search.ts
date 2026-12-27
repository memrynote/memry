/**
 * Fuzzy Search Utility
 * Provides fuzzy matching for wiki-link and tag autocomplete
 */

export interface FuzzyMatch<T> {
  item: T
  score: number
  matches: number[] // indices of matched characters
}

const CHAR_SPACE = 32
const CHAR_HYPHEN = 45
const CHAR_UNDERSCORE = 95

/**
 * Score an already-lowercased query against an already-lowercased text without
 * allocating match-index arrays. Returns 0 when not all characters match.
 */
export function fuzzyScore(loweredText: string, loweredQuery: string): number {
  const textLen = loweredText.length
  const queryLen = loweredQuery.length
  if (queryLen === 0 || queryLen > textLen) return 0

  let score = 0
  let queryIndex = 0
  let consecutiveMatches = 0
  let targetCode = loweredQuery.charCodeAt(0)

  for (let i = 0; i < textLen; i++) {
    if (loweredText.charCodeAt(i) === targetCode) {
      let startOfWordBonus = 0
      if (i === 0) {
        startOfWordBonus = 20
      } else {
        const prev = loweredText.charCodeAt(i - 1)
        if (prev === CHAR_SPACE || prev === CHAR_HYPHEN || prev === CHAR_UNDERSCORE) {
          startOfWordBonus = 20
        }
      }

      score += 100 - i + consecutiveMatches * 10 + startOfWordBonus
      consecutiveMatches++
      queryIndex++
      if (queryIndex === queryLen) return score
      targetCode = loweredQuery.charCodeAt(queryIndex)
    } else {
      consecutiveMatches = 0
    }
  }

  return 0
}

/**
 * Fuzzy search through items matching non-consecutive characters
 * @param items - Array of items to search
 * @param query - Search query string
 * @param keys - Object keys to search within
 * @returns Filtered and sorted array of items
 */
export function fuzzySearch<T>(items: T[], query: string, keys: (keyof T)[]): T[] {
  if (!query || query.trim() === '') {
    return items
  }

  const searchQuery = query.toLowerCase()
  const keyCount = keys.length
  const scored: Array<{ item: T; score: number }> = []

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    let bestScore = 0

    for (let k = 0; k < keyCount; k++) {
      const raw = item[keys[k]]
      const value =
        typeof raw === 'string' ? raw.toLowerCase() : raw == null ? '' : String(raw).toLowerCase()

      const score = fuzzyScore(value, searchQuery)
      if (score > bestScore) {
        bestScore = score
      }
    }

    if (bestScore > 0) {
      scored.push({ item, score: bestScore })
    }
  }

  return scored.toSorted((a, b) => b.score - a.score).map((m) => m.item)
}

/**
 * Get highlighted version of text with matched characters
 * Useful for rendering search results
 * @param text - Original text
 * @param matches - Array of matched character indices
 * @returns Text with match markers
 */
export function highlightMatches(text: string, matches: number[]): string {
  if (!matches || matches.length === 0) return text

  let result = ''
  let lastIndex = 0

  for (const matchIndex of matches) {
    result += text.slice(lastIndex, matchIndex)
    result += `<mark>${text[matchIndex]}</mark>`
    lastIndex = matchIndex + 1
  }

  result += text.slice(lastIndex)
  return result
}
