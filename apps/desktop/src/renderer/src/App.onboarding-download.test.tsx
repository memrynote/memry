import { commands } from '../../generated/bindings'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { resetVaultSwitchState } from '@/lib/vault-switch-state'
import type * as TauriEventModule from '@/services/tauri-event'

// The window's own Tauri event channels (quit flush, vault events); this test drives none. The
// onboarding vault list reads once `sync:linking-finalized` is live, so that one stays real.
vi.mock('@/services/tauri-event', async (importOriginal) => {
  const real = await importOriginal<typeof TauriEventModule>()
  const { events } = await import('../../generated/bindings')
  return {
    ...real,
    subscribeToEvent: ((event, callback, onListening) =>
      (event as unknown) === events.syncLinkingFinalizedEvent
        ? real.subscribeToEvent(event, callback, onListening)
        : () => undefined) as typeof real.subscribeToEvent
  }
})

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: { status: 'authenticated', email: 'kaan@example.com' } })
}))

// With no vault open, the App gate shows onboarding, and a pending switch swaps it for the
// switching screen. A download from onboarding opens no vault it would leave, so it must not
// start one: onboarding would unmount mid-download and a failure would show nothing.
describe('App gate, downloading an account vault from onboarding', () => {
  beforeEach(() => {
    resetVaultSwitchState()
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      isOpen: false,
      path: null,
      revision: 1,
      isIndexing: false,
      indexProgress: 0,
      error: null
    })
    vi.mocked(commands.vaultList).mockResolvedValue({
      vaults: [
        {
          path: '/Users/k/Old',
          name: 'Old',
          noteCount: 0,
          taskCount: 0,
          lastOpened: '2026-09-01T00:00:00.000Z',
          isDefault: false
        }
      ],
      currentVault: null,
      sandbox: { path: '/userData/Sandbox', exists: false }
    })
    vi.mocked(commands.vaultListAccount).mockResolvedValue([
      {
        vaultUuid: 'uuid-work',
        name: 'Work',
        itemCount: 3,
        createdAt: null,
        localPath: null,
        suggestedPath: '/Users/k/Documents/Memry/work'
      }
    ])
    vi.mocked(commands.vaultDownloadRemote).mockResolvedValue({
      success: false,
      vault: null,
      error: 'The sync server is unreachable'
    })
  })

  it('keeps a failed download on screen', async () => {
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: /Open from Memrynote Sync/ }))
    await screen.findByRole('radio', { name: /Work/ })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open vault' }))
    })

    expect(commands.vaultDownloadRemote).toHaveBeenCalledWith('uuid-work', expect.any(String))
    expect(await screen.findByText('The sync server is unreachable')).toBeInTheDocument()
  })
})
