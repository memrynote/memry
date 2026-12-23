import { describe, it, expect } from 'vitest'
import { formatColumnId, getColumnLabel } from './contract-display-names'

describe('formatColumnId', () => {
  it('splits camelCase words', () => {
    expect(formatColumnId('dueDate')).toBe('Due Date')
    expect(formatColumnId('item2Name')).toBe('Item2 Name')
  })

  it('keeps an acronym together', () => {
    expect(formatColumnId('ISBN')).toBe('ISBN')
    expect(formatColumnId('URL')).toBe('URL')
    expect(formatColumnId('myURL')).toBe('My URL')
    expect(formatColumnId('URLField')).toBe('URL Field')
  })

  it('splits after a non-ASCII lowercase letter', () => {
    expect(formatColumnId('kayıtNo')).toBe('Kayıt No')
  })

  it('leaves ids without a camelCase boundary as written', () => {
    expect(formatColumnId('formula.x')).toBe('Formula.x')
    expect(formatColumnId('Due date')).toBe('Due date')
    expect(formatColumnId('')).toBe('')
  })
})

describe('getColumnLabel', () => {
  it('translates a built-in column id', () => {
    expect(getColumnLabel('wordCount')).toBe('Word count')
  })

  it('translates the project link but keeps custom property spelling', () => {
    expect(getColumnLabel('project')).toBe('Project')
    expect(getColumnLabel('pROJECT')).toBe('pROJECT')
    expect(getColumnLabel('ISBN')).toBe('ISBN')
    expect(getColumnLabel('dueDate')).toBe('dueDate')
    expect(getColumnLabel('formula.x')).toBe('Formula.x')
  })

  it('uses the caller fallback for an unknown id', () => {
    expect(getColumnLabel('ISBN', 'Book number')).toBe('Book number')
  })
})
