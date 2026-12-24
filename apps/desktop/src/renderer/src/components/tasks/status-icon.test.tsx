import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { InteractiveStatusIcon } from './status-icon'

describe('InteractiveStatusIcon', () => {
  it('names the toggle with the translated complete and uncomplete actions', () => {
    const onClick = vi.fn()
    const { rerender } = render(
      <InteractiveStatusIcon type="todo" color="#888" isCompleted={false} onClick={onClick} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mark complete' }))
    expect(onClick).toHaveBeenCalledTimes(1)

    rerender(<InteractiveStatusIcon type="todo" color="#888" isCompleted onClick={onClick} />)

    fireEvent.click(screen.getByRole('button', { name: 'Mark incomplete' }))
    expect(onClick).toHaveBeenCalledTimes(2)
  })
})
