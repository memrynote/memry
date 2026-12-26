import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const offered = vi.hoisted(() => ({ handler: null as ((url: string) => void) | null }))

vi.mock('../../../generated/bindings', () => ({
  events: {
    externalLinkOfferedEvent: {
      listen: (handler: (event: { payload: { url: string } }) => void) => {
        offered.handler = (url) => handler({ payload: { url } })
        return Promise.resolve(() => {
          offered.handler = null
        })
      }
    }
  }
}))

import { ExternalLinkOfferDialog } from './external-link-offer-dialog'

const URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=s'

describe('ExternalLinkOfferDialog', () => {
  it('shows a link no browser opened, copies it, and closes', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    })
    render(<ExternalLinkOfferDialog />)
    expect(screen.queryByRole('dialog')).toBeNull()

    act(() => offered.handler?.(URL))

    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('textbox')).toHaveProperty('value', URL)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    })
    expect(writeText).toHaveBeenCalledWith(URL)
    expect(screen.getByText('Link copied.')).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
