import { Activity, memo } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import {
  getCalendarPropertiesStoreCount,
  useCalendarProperties
} from '@/hooks/use-calendar-properties'
import { commands, events } from '../../../generated/bindings'

let revision = 0

function emitVaultStatus(path: string | null, isOpen: boolean): void {
  const payload = {
    isOpen,
    path,
    isIndexing: false,
    indexProgress: 100,
    error: null,
    revision: ++revision
  }
  for (const [notify] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
    notify({ event: 'vault-status-changed-event', id: 1, payload })
  }
}

function emitPropertyDefinitionChanged(name: string): void {
  for (const [notify] of vi.mocked(events.propertyDefinitionChangedEvent.listen).mock.calls) {
    notify({ event: 'property-definition-changed-event', id: 1, payload: { name } })
  }
}

function PropertyConsumer({ index, propName }: { index: number; propName: string }) {
  const { isEnabled, setEnabled } = useCalendarProperties()
  return (
    <button
      type="button"
      data-testid={`prop-${index}`}
      onClick={() => void setEnabled(propName, !isEnabled(propName))}
    >
      {String(isEnabled(propName))}
    </button>
  )
}

describe('useCalendarProperties shared vault-scoped cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(commands.notesGetCalendarPropertyNames).mockResolvedValue(['due_date'])
    vi.mocked(commands.notesSetCalendarPropertyVisibility).mockResolvedValue(null)
  })

  it('deduplicates 50 mounted PropertyRow consumers into 1 IPC call and syncs toggles across all rows', async () => {
    const indices = Array.from({ length: 50 }, (_, i) => i)
    render(
      <VaultScopeProvider vaultPath="/vault-a">
        {indices.map((i) => (
          <PropertyConsumer key={i} index={i} propName="due_date" />
        ))}
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('prop-0')).toHaveTextContent('true')
      expect(screen.getByTestId('prop-49')).toHaveTextContent('true')
    })

    expect(commands.notesGetCalendarPropertyNames).toHaveBeenCalledTimes(1)

    // Toggling from row 0 immediately updates all 50 consumers.
    await act(async () => {
      screen.getByTestId('prop-0').click()
    })

    expect(commands.notesSetCalendarPropertyVisibility).toHaveBeenCalledWith('due_date', false)
    expect(screen.getByTestId('prop-0')).toHaveTextContent('false')
    expect(screen.getByTestId('prop-49')).toHaveTextContent('false')
  })

  it('rolls back optimistic toggle when setCalendarPropertyVisibility rejects', async () => {
    vi.mocked(commands.notesSetCalendarPropertyVisibility).mockRejectedValueOnce(
      new Error('denied')
    )

    render(
      <VaultScopeProvider vaultPath="/vault-a">
        <PropertyConsumer index={0} propName="due_date" />
      </VaultScopeProvider>
    )

    await waitFor(() => expect(screen.getByTestId('prop-0')).toHaveTextContent('true'))

    await act(async () => {
      screen.getByTestId('prop-0').click()
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByTestId('prop-0')).toHaveTextContent('true'))
  })

  it('reloads on property-definition-changed-event and isolates/evicts across vault switches', async () => {
    const MemoConsumer = memo(PropertyConsumer)
    vi.mocked(commands.notesGetCalendarPropertyNames).mockResolvedValueOnce(['due_date'])

    function Shell({ mode, vaultPath }: { mode: 'visible' | 'hidden'; vaultPath: string }) {
      return (
        <Activity mode={mode}>
          <VaultScopeProvider vaultPath={vaultPath}>
            <MemoConsumer index={0} propName="due_date" />
            <MemoConsumer index={1} propName="publish_date" />
          </VaultScopeProvider>
        </Activity>
      )
    }

    const { rerender } = render(<Shell mode="visible" vaultPath="/vault-a" />)
    await waitFor(() => {
      expect(screen.getByTestId('prop-0')).toHaveTextContent('true')
      expect(screen.getByTestId('prop-1')).toHaveTextContent('false')
    })
    expect(getCalendarPropertiesStoreCount()).toBe(1)

    // Live property definition change reloads fresh names.
    vi.mocked(commands.notesGetCalendarPropertyNames).mockResolvedValueOnce([
      'due_date',
      'publish_date'
    ])
    await act(async () => {
      emitPropertyDefinitionChanged('publish_date')
    })
    await waitFor(() => expect(screen.getByTestId('prop-1')).toHaveTextContent('true'))

    // Switch to vault-b and hide vault-a: store is evicted when vault-a unsubscribes.
    await act(async () => {
      emitVaultStatus('/vault-b', true)
    })
    rerender(<Shell mode="hidden" vaultPath="/vault-a" />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(getCalendarPropertiesStoreCount()).toBe(0)

    // Switch back to vault-a and reveal: reloads fresh data from vault-a.
    vi.mocked(commands.notesGetCalendarPropertyNames).mockResolvedValueOnce([])
    rerender(<Shell mode="visible" vaultPath="/vault-a" />)
    await act(async () => {
      emitVaultStatus('/vault-a', true)
    })
    await waitFor(() => {
      expect(screen.getByTestId('prop-0')).toHaveTextContent('false')
      expect(screen.getByTestId('prop-1')).toHaveTextContent('false')
    })
    expect(getCalendarPropertiesStoreCount()).toBe(1)
  })
})
