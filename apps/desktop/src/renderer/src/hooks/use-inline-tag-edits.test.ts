import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { mergeInlineTagEdits, useInlineTagEdits, type InlineTagEdit } from './use-inline-tag-edits'

describe('mergeInlineTagEdits', () => {
  it.each([
    ['ASCII case', 'Foo', 'foo'],
    ['Turkish dotted capital I', 'İstanbul', 'istanbul']
  ])('an add then a remove of one tag (%s) nets a remove', (_, added, removed) => {
    expect(
      mergeInlineTagEdits({ add: [added], remove: [] }, { add: [], remove: [removed] })
    ).toEqual({ add: [], remove: [removed] })
  })

  it.each([
    ['ASCII case', 'foo', 'Foo'],
    ['Turkish dotted capital I', 'istanbul', 'İstanbul']
  ])('a remove then a re-add (%s) nets an add with the later spelling', (_, removed, added) => {
    expect(
      mergeInlineTagEdits({ add: [], remove: [removed] }, { add: [added], remove: [] })
    ).toEqual({ add: [added], remove: [] })
  })

  it('keeps the union of disjoint edits', () => {
    const merged = mergeInlineTagEdits(
      { add: ['alpha'], remove: ['beta'] },
      { add: ['gamma'], remove: ['delta'] }
    )
    expect(merged.add.toSorted()).toEqual(['alpha', 'gamma'])
    expect(merged.remove.toSorted()).toEqual(['beta', 'delta'])
  })

  it('merges two empty edits into an empty edit', () => {
    expect(mergeInlineTagEdits({ add: [], remove: [] }, { add: [], remove: [] })).toEqual({
      add: [],
      remove: []
    })
  })
})

describe('useInlineTagEdits', () => {
  function setup() {
    const onEdit = vi.fn<(edit: InlineTagEdit) => void>()
    const { result } = renderHook(() => useInlineTagEdits(onEdit))
    return { report: result.current, onEdit }
  }

  it('seeds the baseline from the load report without emitting (#1454)', () => {
    const { report, onEdit } = setup()
    report(['work', 'ideas'], 'load')
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('emits only the diff against the loaded tags on the next report', () => {
    const { report, onEdit } = setup()
    report(['work', 'ideas'], 'load')
    report(['work', 'travel'], 'edit')
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledWith({ add: ['travel'], remove: ['ideas'] })
  })

  it('emits nothing for a report identical to the last one', () => {
    const { report, onEdit } = setup()
    report(['work'], 'load')
    report(['work'], 'edit')
    expect(onEdit).not.toHaveBeenCalled()
  })
})
