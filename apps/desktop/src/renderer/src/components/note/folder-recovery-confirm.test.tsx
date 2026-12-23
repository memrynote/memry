import { describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { askFolderRecovery, current } from '@/lib/folder-recovery-question'
import { FolderRecoveryConfirm } from './folder-recovery-confirm'

const confirmButton = () => screen.getByRole('button', { name: 'Move to recovery folder' })

/** Waits until the shown question can be confirmed. */
async function armed(folder: string): Promise<void> {
  expect(await screen.findByText(new RegExp(folder))).toBeInTheDocument()
  await waitFor(() => expect(confirmButton()).toBeEnabled())
}

describe('FolderRecoveryConfirm', () => {
  it('shows folder, recovery location, and no-auto-purge copy, and handles Confirm vs Cancel', async () => {
    const user = userEvent.setup()
    render(<FolderRecoveryConfirm />)
    const first = askFolderRecovery('Work', '.memry/folder-recovery')
    const second = askFolderRecovery('Archive', '.memry/folder-recovery')

    expect(await screen.findByText(/Work/)).toBeInTheDocument()
    expect(screen.getByText(/\.memry\/folder-recovery/)).toBeInTheDocument()
    expect(screen.getByText(/never deletes recovery folders automatically/i)).toBeInTheDocument()
    // Disarmed initially for 500ms.
    expect(confirmButton()).toBeDisabled()

    await armed('Work')
    await user.click(confirmButton())
    expect(await first).toBe(true)

    expect(current()?.folder).toBe('Archive')
    await armed('Archive')
    await user.click(screen.getByRole('button', { name: 'Keep folder' }))
    expect(await second).toBe(false)
    expect(current()).toBeNull()
  })

  it('does not confirm the next folder on a double click meant for the last', async () => {
    const user = userEvent.setup()
    render(<FolderRecoveryConfirm />)
    const first = askFolderRecovery('One', '.memry/folder-recovery')
    const second = askFolderRecovery('Two', '.memry/folder-recovery')

    await armed('One')
    await user.click(confirmButton())
    await user.click(confirmButton())
    expect(await first).toBe(true)
    expect(current()?.folder).toBe('Two')

    await armed('Two')
    await user.keyboard('{Escape}')
    expect(await second).toBe(false)
    expect(current()).toBeNull()
  })
})
