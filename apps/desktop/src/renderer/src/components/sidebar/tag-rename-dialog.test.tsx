import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { TagRenameDialog } from './tag-rename-dialog'

vi.mock('@memry/i18n/renderer', () => ({
  useT: (ns: string) => ({ t: (key: string) => `${ns}:${key}` })
}))

function renderDialog(onSubmit: (newName: string) => Promise<void>): void {
  render(<TagRenameDialog tag="work" open onOpenChange={vi.fn()} onSubmit={onSubmit} />)
}

function saveButton(): HTMLElement {
  return screen.getByRole('button', { name: 'common:button.save' })
}

describe('TagRenameDialog', () => {
  it('disables Save and ignores Enter while the name is blank, without English text', () => {
    const onSubmit = vi.fn(async () => {})
    renderDialog(onSubmit)
    const input = screen.getByLabelText('notes:phaseF.componentsSidebarTagRenameDialog.newName')

    fireEvent.change(input, { target: { value: '   ' } })
    expect(saveButton()).toBeDisabled()

    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(saveButton())

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.queryByText('Tag name cannot be empty')).toBeNull()
    expect(input).not.toHaveAttribute('aria-invalid')
  })

  it('shows the translated fallback when onSubmit rejects with a non-Error', async () => {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the non-Error rejection is the case under test
    renderDialog(() => Promise.reject('boom'))
    const input = screen.getByLabelText('notes:phaseF.componentsSidebarTagRenameDialog.newName')

    fireEvent.change(input, { target: { value: 'renamed' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(screen.getByText('errors:tag.renameFailed')).toBeInTheDocument())
    expect(screen.queryByText('Rename failed')).toBeNull()
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })
})
