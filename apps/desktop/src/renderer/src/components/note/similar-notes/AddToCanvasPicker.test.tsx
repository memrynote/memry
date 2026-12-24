import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listCanvases: vi.fn(),
  toastError: vi.fn(),
  t: (key: string) => key
}))

vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: mocks.t }) }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/services/canvas-service', () => ({ canvasService: { list: mocks.listCanvases } }))

import { AddToCanvasPicker } from './AddToCanvasPicker'

describe('AddToCanvasPicker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports a failed canvas list and lists again on the next open', async () => {
    const user = userEvent.setup()
    mocks.listCanvases.mockRejectedValueOnce(new Error('index unavailable'))
    render(<AddToCanvasPicker noteTitle="B" onPick={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: 'similarNotes.addToCanvasAria' })
    await user.click(trigger)
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('canvas.loadFailed'))

    mocks.listCanvases.mockResolvedValueOnce({
      canvases: [{ id: 'c1', title: 'Board', ownerNoteId: null }]
    })
    await user.keyboard('{Escape}')
    await user.click(trigger)
    expect(await screen.findByText('Board')).toBeInTheDocument()
    expect(mocks.listCanvases).toHaveBeenCalledTimes(2)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })
})
