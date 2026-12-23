import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { SelectionCheckbox } from './selection-checkbox'

describe('SelectionCheckbox', () => {
  it('reveals a hover-only unchecked box when it takes keyboard focus', () => {
    render(<SelectionCheckbox state="unchecked" onToggle={vi.fn()} label="Select row" />)

    const box = screen.getByRole('checkbox', { name: 'Select row' })
    expect(box).toHaveClass('opacity-0', 'group-hover/row:opacity-100', 'focus-visible:opacity-100')
  })

  it('keeps a checked box visible without hover or focus', () => {
    render(<SelectionCheckbox state="checked" onToggle={vi.fn()} label="Select row" />)

    const box = screen.getByRole('checkbox', { name: 'Select row' })
    expect(box).toHaveAttribute('aria-checked', 'true')
    expect(box).not.toHaveClass('opacity-0')
  })
})
