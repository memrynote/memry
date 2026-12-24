import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PropertyOptionRenameUnfinishedEvent } from '../../../generated/bindings'

const bus = vi.hoisted(() => ({
  listener: null as ((event: { payload: unknown }) => void) | null,
  unlisten: vi.fn()
}))

vi.mock('../../../generated/bindings', () => ({
  events: {
    propertyOptionRenameUnfinishedEvent: {
      listen: (handler: (event: { payload: unknown }) => void) => {
        bus.listener = handler
        return Promise.resolve(bus.unlisten)
      }
    }
  }
}))

const toastFn = vi.hoisted(() => ({ error: vi.fn() }))

vi.mock('sonner', () => ({ toast: toastFn }))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key
  })
}))

import { OptionRenameUnfinishedNotice } from './option-rename-unfinished-notice'

const send = (event: PropertyOptionRenameUnfinishedEvent): void =>
  bus.listener?.({ payload: event })

beforeEach(() => {
  vi.clearAllMocks()
  bus.listener = null
})

describe('OptionRenameUnfinishedNotice', () => {
  it('tells the user how many notes still hold the old option', () => {
    render(<OptionRenameUnfinishedNotice />)

    send({ property: 'Stage', from: 'Draft', to: 'Ready', notes: 3 })

    expect(toastFn.error).toHaveBeenCalledTimes(1)
    const [text, options] = toastFn.error.mock.calls[0] as [string, { id: string }]
    expect(text).toBe(
      'property.optionRenameUnfinished {"count":3,"property":"Stage","from":"Draft","to":"Ready"}'
    )
    expect(options.id).toBe('option-rename-unfinished:Stage:Draft:Ready')
  })
})
