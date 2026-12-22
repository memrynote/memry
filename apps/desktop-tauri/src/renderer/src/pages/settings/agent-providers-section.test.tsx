import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Bindings from '../../../../generated/bindings'
import { readAgentModelPreference } from '@/agent-chat/agent-model-preference'
import { installNotPortedShim, type NotPortedHost } from '@/lib/not-ported'
import { AgentProvidersSection } from './agent-providers-section'

const localProvider = vi.hoisted(() => ({
  agentGetLocalProviderSettings: vi.fn(),
  agentGetBackendStatuses: vi.fn(),
  agentGetToolGrants: vi.fn(),
  agentGetPreferences: vi.fn(),
  agentSetPreferences: vi.fn()
}))
vi.mock('../../../../generated/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof Bindings>()
  return { ...actual, commands: { ...actual.commands, ...localProvider } }
})

describe('AgentProvidersSection permissions', () => {
  beforeEach(() => {
    localStorage.clear()
    if (!HTMLElement.prototype.hasPointerCapture) {
      HTMLElement.prototype.hasPointerCapture = vi.fn(() => false)
    }
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn()
    }
    localProvider.agentGetLocalProviderSettings.mockResolvedValue({
      preset: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: '',
      apiKeyConfigured: false,
      allowNonLoopback: false,
      thinking: 'default'
    })
    localProvider.agentGetBackendStatuses.mockResolvedValue({
      claude_cli: { backend: 'claude_cli', available: true, version: '2.1.354' },
      codex_cli: { backend: 'codex_cli', available: true, version: '0.179.0' },
      antigravity_cli: { backend: 'antigravity_cli', available: false, reason: 'missing_binary' },
      local_openai_compatible: { backend: 'local_openai_compatible', available: false }
    })
    localProvider.agentGetToolGrants.mockResolvedValue({ tools: [] })
    localProvider.agentGetPreferences.mockResolvedValue({
      accessMode: 'vault_only',
      toolApprovalMode: 'always_accept'
    })
    localProvider.agentSetPreferences.mockImplementation(async (input) => ({
      accessMode: 'vault_only',
      toolApprovalMode: 'always_accept',
      ...input
    }))
    // As the app installs it: every agent call that is not ported rejects through the shim.
    const host: NotPortedHost = {}
    installNotPortedShim(host)
    window.api.agent = (host.api as typeof window.api).agent
  })

  it('reads and saves the preferences over the Rust commands, not the not-ported shim', async () => {
    render(<AgentProvidersSection />)

    expect(await screen.findByRole('radio', { name: 'Always allow' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.getByRole('radio', { name: 'Vault only' })).toHaveAttribute(
      'aria-checked',
      'true'
    )

    fireEvent.click(screen.getByRole('radio', { name: 'Computer access' }))
    await waitFor(() =>
      expect(localProvider.agentSetPreferences).toHaveBeenCalledWith({
        accessMode: 'computer_access'
      })
    )
    expect(screen.getByRole('radio', { name: 'Computer access' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
  })

  it.each([
    { pick: 'Ask before changes', stored: 'Always allow' },
    { pick: 'Computer access', stored: 'Vault only' }
  ])(
    'shows the stored mode ($stored) and an error when saving $pick fails',
    async ({ pick, stored }) => {
      localProvider.agentSetPreferences.mockRejectedValue(new Error('config write failed'))
      render(<AgentProvidersSection />)

      fireEvent.click(await screen.findByRole('radio', { name: pick }))

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The change was not saved. The setting shown is the one in effect.'
      )
      expect(screen.getByRole('radio', { name: stored })).toHaveAttribute('aria-checked', 'true')
      expect(screen.getByRole('radio', { name: pick })).toHaveAttribute('aria-checked', 'false')
      expect(localProvider.agentGetPreferences).toHaveBeenCalledTimes(2)
    }
  )

  it('tells the owner that Always allow never unlocks a locked note or folder (#2607)', async () => {
    render(<AgentProvidersSection />)

    expect(
      await screen.findByText(/locked notes and folders stay read-only in both modes/i)
    ).toBeInTheDocument()
  })

  it('updates both summarizeAgent and Agent Chat default provider from Default agent', async () => {
    const setAISettings = vi.fn().mockResolvedValue({ success: true })
    window.api.settings = {
      ...window.api.settings,
      getAISettings: vi.fn().mockResolvedValue({ enabled: true, summarizeAgent: 'auto' }),
      setAISettings
    }
    const onDefaultAgentSaved = vi.fn()
    render(<AgentProvidersSection onDefaultAgentSaved={onDefaultAgentSaved} />)

    await screen.findByText('Detected · v0.179.0')
    await userEvent.click(screen.getByRole('combobox', { name: 'Default agent' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Codex' }))

    await waitFor(() => expect(setAISettings).toHaveBeenCalledWith({ summarizeAgent: 'codex_cli' }))
    expect(onDefaultAgentSaved).toHaveBeenCalledWith('codex_cli')
    expect(readAgentModelPreference()?.provider).toBe('codex_cli')
  })
})
