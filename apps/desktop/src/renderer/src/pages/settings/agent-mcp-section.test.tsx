import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Bindings from '../../../../generated/bindings'
import { AgentMcpSection } from './agent-mcp-section'

const agentMcp = vi.hoisted(() => ({
  agentMcpGetStatus: vi.fn(),
  agentMcpRotateToken: vi.fn()
}))
vi.mock('../../../../generated/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof Bindings>()
  return { ...actual, commands: { ...actual.commands, ...agentMcp } }
})

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const writeTextMock = vi.fn()

/** `userEvent.setup()` installs its own clipboard, so the stub goes on after it. */
function setupUser(): ReturnType<typeof userEvent.setup> {
  const user = userEvent.setup()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: writeTextMock }
  })
  return user
}

describe('AgentMcpSection', () => {
  beforeEach(() => {
    writeTextMock.mockReset()
    toastError.mockReset()
    agentMcp.agentMcpGetStatus.mockReset().mockResolvedValue({
      url: 'http://127.0.0.1:1234',
      ['token']: 'local-token-placeholder',
      toolCount: 20
    })
    agentMcp.agentMcpRotateToken.mockReset().mockResolvedValue({
      url: 'http://127.0.0.1:1234',
      ['token']: 'rotated-local-token-placeholder',
      toolCount: 20
    })
  })

  it('loads status, copies values, and rotates the token', async () => {
    const user = setupUser()
    render(<AgentMcpSection />)

    expect(await screen.findByText('http://127.0.0.1:1234/mcp')).toBeInTheDocument()
    expect(screen.queryByText('local-token-placeholder')).not.toBeInTheDocument()
    expect(screen.getByText('loca••••••••lder')).toBeInTheDocument()
    expect(screen.getByText('20 tools')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Copy URL' }))
    expect(writeTextMock).toHaveBeenCalledWith('http://127.0.0.1:1234/mcp')

    await user.click(screen.getByRole('button', { name: 'Copy Bearer token' }))
    expect(writeTextMock).toHaveBeenCalledWith('local-token-placeholder')

    await user.click(screen.getByRole('button', { name: 'Rotate token' }))

    await waitFor(() => {
      expect(agentMcp.agentMcpRotateToken).toHaveBeenCalled()
    })
    expect(await screen.findByText('rota••••••••lder')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy Bearer token' }))
    expect(writeTextMock).toHaveBeenLastCalledWith('rotated-local-token-placeholder')
  })

  it('copies client configs with the /mcp endpoint and live token filled in', async () => {
    const user = setupUser()
    render(<AgentMcpSection />)

    await user.click(await screen.findByRole('button', { name: 'Copy Claude Desktop config' }))
    expect(JSON.parse(writeTextMock.mock.lastCall?.[0] as string)).toEqual({
      mcpServers: {
        memrynote: {
          command: 'npx',
          args: [
            '-y',
            'mcp-remote',
            'http://127.0.0.1:1234/mcp',
            '--allow-http',
            '--header',
            'Authorization:${MEMRYNOTE_AUTH}'
          ],
          env: { MEMRYNOTE_AUTH: 'Bearer local-token-placeholder' }
        }
      }
    })

    await user.click(screen.getByRole('button', { name: 'Copy Claude Code config' }))
    expect(writeTextMock).toHaveBeenLastCalledWith(
      'claude mcp add --transport http memrynote http://127.0.0.1:1234/mcp --header "Authorization: Bearer local-token-placeholder"'
    )

    expect(screen.getByText(/PERMISSION_DENIED/)).toBeInTheDocument()
    expect(screen.getByText(/URL and token change when memrynote restarts/)).toBeInTheDocument()
  })

  it('opens with the server stopped: no copy actions, no thrown render', async () => {
    agentMcp.agentMcpGetStatus.mockResolvedValue({ url: null, ['token']: null, toolCount: 0 })
    render(<AgentMcpSection />)

    expect(await screen.findByText('0 tools')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy Claude Desktop config' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Copy Claude Code config' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Copy URL' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Copy Bearer token' })).toBeDisabled()
  })

  it('shows an error toast and keeps the old token when rotation fails', async () => {
    agentMcp.agentMcpRotateToken.mockRejectedValue(new Error('rotate failed'))
    const user = setupUser()
    render(<AgentMcpSection />)

    await user.click(await screen.findByRole('button', { name: 'Rotate token' }))

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('Action failed')
    })
    expect(screen.getByText('loca••••••••lder')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rotate token' })).toBeEnabled()
  })
})
