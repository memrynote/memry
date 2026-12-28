import { describe, expect, it } from 'vitest'
import {
  createNoteNameIndex,
  findExactNoteInIndex,
  isExactMatch,
  linkTargetFor,
  linkTargetFromIndex,
  rankNoteNames,
  rankNoteNamesFromIndex,
  sharedNames,
  sharedTitles
} from './note-name-rank'

const ai = {
  id: 'n1',
  title: 'Artificial Intelligence',
  path: 'Artificial Intelligence.md',
  aliases: ['AI', 'Yapay Zeka']
}
const reading = { id: 'n2', title: 'Reading list', path: 'Reading list.md', aliases: [] }
const aiTitled = { id: 'n3', title: 'AI', path: 'Work/AI.md', aliases: [] }

function ranked(query: string, notes = [ai, reading]) {
  return rankNoteNames(query, notes).map(({ note, name }) => [note.id, name])
}

describe('rankNoteNames', () => {
  it('returns every note as a title match for an empty query', () => {
    expect(ranked('  ')).toEqual([
      ['n1', null],
      ['n2', null]
    ])
  })

  it('matches a note by an other name, once, with the name that matched', () => {
    expect(ranked('yapay')).toEqual([['n1', 'Yapay Zeka']])
  })

  it('puts an exact name first, case and spacing folded', () => {
    expect(ranked(' ai ')).toEqual([
      ['n1', 'AI'],
      ['n2', null]
    ])
  })

  it('ranks an exact title above an exact name', () => {
    expect(ranked('AI', [ai, aiTitled])).toEqual([
      ['n3', null],
      ['n1', 'AI']
    ])
  })

  it('prefers the title when the title and a name both match', () => {
    expect(ranked('artif')).toEqual([['n1', null]])
  })
})

describe('isExactMatch', () => {
  it('reads the matched name, else the title', () => {
    expect(isExactMatch('yapay zeka', { note: ai, name: 'Yapay Zeka' })).toBe(true)
    expect(isExactMatch('yapay', { note: ai, name: 'Yapay Zeka' })).toBe(false)
    expect(isExactMatch('READING LIST', { note: reading, name: null })).toBe(true)
  })
})

describe('linkTargetFor', () => {
  it('writes the title, or the path stem when another note shares the title', () => {
    const shared = sharedTitles([aiTitled, { ...aiTitled, id: 'n4', path: 'ai.md' }, reading])
    expect(linkTargetFor(aiTitled, shared)).toBe('Work/AI')
    expect(linkTargetFor({ ...aiTitled, path: 'ai.md' }, shared)).toBe('/ai')
    expect(linkTargetFor(reading, shared)).toBe('Reading list')
  })
})

describe('createNoteNameIndex', () => {
  const corpus = [
    ai,
    reading,
    aiTitled,
    { id: 'n4', title: 'ai', path: 'ai.md', aliases: ['ML', 'ml'] },
    { id: 'n5', title: 'CamelCaseGuide', path: 'Dev/CamelCaseGuide.md', aliases: ['ML'] },
    { id: 'n6', title: 'İstanbul Planı', path: 'Tr/İstanbul Planı.md', aliases: ['İş', '計画'] },
    { id: 'n7', title: 'Plan', path: 'Work/Plan.md', aliases: [] },
    { id: 'n8', title: 'plan', path: 'plan.md', aliases: [] }
  ]

  it('matches rankNoteNames, sharedTitles, sharedNames, and linkTargetFor across queries', () => {
    const index = createNoteNameIndex(corpus)

    expect(index.sharedTitles).toEqual(sharedTitles(corpus))
    expect(index.sharedNames).toEqual(sharedNames(corpus))
    // 'ML' appears on both n4 and n5 (shared), while n4 repeating 'ML'/'ml' alone stays counted once per note.
    expect(index.sharedNames.has('ml')).toBe(true)
    expect(index.sharedNames.has('ai')).toBe(false)

    for (const note of corpus) {
      expect(linkTargetFromIndex(note, index)).toBe(linkTargetFor(note, index.sharedTitles))
    }

    const queries = ['', '   ', 'AI', 'ai', 'yapay', 'ccg', 'ist', 'iş', '計画', 'plan', 'zzz']
    for (const query of queries) {
      const fromIndex = rankNoteNamesFromIndex(query, index).map(({ note, name }) => [
        note.id,
        name
      ])
      const direct = rankNoteNames(query, corpus).map(({ note, name }) => [note.id, name])
      expect(fromIndex, `query=${JSON.stringify(query)}`).toEqual(direct)

      const exactDirect = query
        ? rankNoteNames(query, corpus).find((match) => isExactMatch(query, match))?.note
        : undefined
      expect(findExactNoteInIndex(query, index)).toBe(exactDirect)
    }
  })

  it('keeps first-seen note in byTargetLower and byTitleLower for heading resolution', () => {
    const index = createNoteNameIndex(corpus)
    expect(index.byTargetLower.get('work/plan')?.id).toBe('n7')
    expect(index.byTargetLower.get('/plan')?.id).toBe('n8')
    expect(index.byTitleLower.get('plan')?.id).toBe('n7')
  })
})
