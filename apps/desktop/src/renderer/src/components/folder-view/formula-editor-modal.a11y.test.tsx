import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { FormulaEditorModal } from './formula-editor-modal'

describe('FormulaEditorModal accessibility', () => {
  it('names the function reference help button', () => {
    render(<FormulaEditorModal open onOpenChange={vi.fn()} sampleNote={null} onSave={vi.fn()} />)

    expect(screen.getByRole('button', { name: /formula functions/i })).toBeInTheDocument()
  })
})
