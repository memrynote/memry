import { expect, it, vi } from 'vitest'
import { AgentMcpDesktopOperations } from '@memry/contracts/agent-mcp-channels'

import { desktopApiOperation } from './desktop-api-registry'

vi.unmock('../../../generated/bindings')

it('resolves every desktop operation without a fallback API', () => {
  // A forwarding service must resolve its own method, not a callable from the DOM fixture.
  const api = Object.getOwnPropertyDescriptor(window, 'api')
  if (api) Object.assign(window, { api: undefined })
  try {
    for (const operation of AgentMcpDesktopOperations) {
      expect(desktopApiOperation(operation), operation).toBeTypeOf('function')
    }
  } finally {
    if (api) Object.defineProperty(window, 'api', api)
  }
})
