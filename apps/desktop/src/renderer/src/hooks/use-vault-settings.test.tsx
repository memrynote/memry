import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GENERAL_SETTINGS_DEFAULTS } from '@memry/contracts/settings-schemas'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { useDateFormat } from '@/hooks/use-date-format'
import { useFeatureFlags } from '@/hooks/use-feature-flags'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import * as settingsServiceModule from '@/services/settings-service'
import { commands, events, type Value } from '../../../generated/bindings'

let revision = 0

function emitVaultStatus(path: string | null, isOpen: boolean) {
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

function emitSettingsChanged(key: string, fields: string[]) {
  for (const [notify] of vi.mocked(events.settingsChangedEvent.listen).mock.calls) {
    notify({ event: 'settings-changed-event', id: 1, payload: { key, fields } })
  }
}

function DateFormatConsumer({ index }: { index: number }) {
  const dateFormat = useDateFormat()
  const { settings } = useGeneralSettings()
  return (
    <div data-testid={`row-${index}`}>
      {dateFormat}|{settings.clockFormat}
    </div>
  )
}

function FeatureConsumer({ index }: { index: number }) {
  const { isEnabled } = useFeatureFlags()
  return <div data-testid={`feat-${index}`}>{String(isEnabled('tasks'))}</div>
}

describe('useVaultSettings caching and invalidation', () => {
  beforeEach(() => {
    vi.mocked(commands.settingsGetGroup).mockImplementation(async (group): Promise<Value> => {
      if (group === 'general') {
        return {
          ...GENERAL_SETTINGS_DEFAULTS,
          dateFormat: 'MM/DD/YYYY',
          clockFormat: '12h'
        }
      }
      if (group === 'features') {
        return { tasks: true, calendar: true, inbox: true }
      }
      return {}
    })
  })

  it('issues <= 1 settings_get_group call across 100 mounted consumers and 0 on scroll remounts', async () => {
    const onSettingsChangedSpy = vi.spyOn(settingsServiceModule, 'onSettingsChanged')
    const initialIndices = Array.from({ length: 100 }, (_, i) => i)

    function VirtualList({ indices }: { indices: number[] }) {
      return (
        <VaultScopeProvider vaultPath="/vault-a">
          {indices.map((i) => (
            <DateFormatConsumer key={i} index={i} />
          ))}
        </VaultScopeProvider>
      )
    }

    const { rerender } = render(<VirtualList indices={initialIndices} />)

    await waitFor(() => {
      expect(screen.getByTestId('row-0')).toHaveTextContent('MM/DD/YYYY|12h')
      expect(screen.getByTestId('row-99')).toHaveTextContent('MM/DD/YYYY|12h')
    })

    const generalCallsAfterMount = vi
      .mocked(commands.settingsGetGroup)
      .mock.calls.filter(([group]) => group === 'general').length
    expect(generalCallsAfterMount).toBe(1)
    expect(onSettingsChangedSpy).toHaveBeenCalledTimes(1)

    // Simulate sliding-window scroll frames mounting new rows and unmounting old ones.
    for (let frame = 1; frame <= 5; frame++) {
      const scrolledIndices = Array.from({ length: 100 }, (_, i) => frame * 20 + i)
      rerender(<VirtualList indices={scrolledIndices} />)
    }

    expect(screen.getByTestId('row-100')).toHaveTextContent('MM/DD/YYYY|12h')
    expect(screen.getByTestId('row-199')).toHaveTextContent('MM/DD/YYYY|12h')

    const generalCallsAfterScroll = vi
      .mocked(commands.settingsGetGroup)
      .mock.calls.filter(([group]) => group === 'general').length
    expect(generalCallsAfterScroll).toBe(1)
    expect(onSettingsChangedSpy).toHaveBeenCalledTimes(1)

    // Even replacing 100% of mounted consumers in the same vault fires 0 settings_get_group calls.
    rerender(<VirtualList indices={Array.from({ length: 100 }, (_, i) => 1000 + i)} />)
    expect(screen.getByTestId('row-1000')).toHaveTextContent('MM/DD/YYYY|12h')
    expect(
      vi.mocked(commands.settingsGetGroup).mock.calls.filter(([group]) => group === 'general')
        .length
    ).toBe(1)
  })

  it('shares a single features group read across 50 consumers independently of general', async () => {
    const indices = Array.from({ length: 50 }, (_, i) => i)
    render(
      <VaultScopeProvider vaultPath="/vault-a">
        {indices.map((i) => (
          <FeatureConsumer key={i} index={i} />
        ))}
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('feat-0')).toHaveTextContent('true')
      expect(screen.getByTestId('feat-49')).toHaveTextContent('true')
    })

    const featureCalls = vi
      .mocked(commands.settingsGetGroup)
      .mock.calls.filter(([group]) => group === 'features').length
    expect(featureCalls).toBe(1)
  })

  it('updates all mounted consumers immediately when settings:changed fires', async () => {
    const indices = Array.from({ length: 20 }, (_, i) => i)
    render(
      <VaultScopeProvider vaultPath="/vault-a">
        {indices.map((i) => (
          <DateFormatConsumer key={i} index={i} />
        ))}
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('row-0')).toHaveTextContent('MM/DD/YYYY|12h')
    })

    vi.mocked(commands.settingsGetGroup).mockResolvedValue({
      ...GENERAL_SETTINGS_DEFAULTS,
      dateFormat: 'YYYY-MM-DD',
      clockFormat: '24h'
    })

    await act(async () => {
      emitSettingsChanged('general', ['dateFormat', 'clockFormat'])
    })

    await waitFor(() => {
      expect(screen.getByTestId('row-0')).toHaveTextContent('YYYY-MM-DD|24h')
      expect(screen.getByTestId('row-19')).toHaveTextContent('YYYY-MM-DD|24h')
    })
  })

  it('isolates scoped vaults and reloads when switching vaults', async () => {
    vi.mocked(commands.settingsGetGroup).mockResolvedValueOnce({
      ...GENERAL_SETTINGS_DEFAULTS,
      dateFormat: 'DD.MM.YYYY',
      clockFormat: '24h'
    })

    const { rerender } = render(
      <VaultScopeProvider vaultPath="/vault-a">
        <DateFormatConsumer index={0} />
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('row-0')).toHaveTextContent('DD.MM.YYYY|24h')
    })

    vi.mocked(commands.settingsGetGroup).mockResolvedValueOnce({
      ...GENERAL_SETTINGS_DEFAULTS,
      dateFormat: 'YYYY-MM-DD',
      clockFormat: '12h'
    })

    await act(async () => {
      emitVaultStatus('/vault-b', true)
    })

    rerender(
      <VaultScopeProvider vaultPath="/vault-b">
        <DateFormatConsumer index={0} />
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('row-0')).toHaveTextContent('YYYY-MM-DD|12h')
    })

    // Returning to vault-a reloads fresh settings since vault-a was marked stale on switch.
    vi.mocked(commands.settingsGetGroup).mockResolvedValueOnce({
      ...GENERAL_SETTINGS_DEFAULTS,
      dateFormat: 'DD/MM/YYYY',
      clockFormat: '24h'
    })

    rerender(
      <VaultScopeProvider vaultPath="/vault-a">
        <DateFormatConsumer index={0} />
      </VaultScopeProvider>
    )

    await act(async () => {
      emitVaultStatus('/vault-a', true)
    })

    await waitFor(() => {
      expect(screen.getByTestId('row-0')).toHaveTextContent('DD/MM/YYYY|24h')
    })
  })

  it('does not poison the cache after an IPC error and retries cleanly on remount', async () => {
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      isOpen: false,
      path: null,
      isIndexing: false,
      indexProgress: 0,
      error: null,
      revision: ++revision
    })
    vi.mocked(commands.settingsGetGroup).mockRejectedValueOnce(new Error('IPC timeout'))

    const first = render(
      <VaultScopeProvider vaultPath="/vault-a">
        <DateFormatConsumer index={0} />
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(commands.settingsGetGroup).toHaveBeenCalledTimes(1)
    })
    first.unmount()

    vi.mocked(commands.settingsGetGroup).mockResolvedValueOnce({
      ...GENERAL_SETTINGS_DEFAULTS,
      dateFormat: 'YYYY-MM-DD',
      clockFormat: '12h'
    })

    render(
      <VaultScopeProvider vaultPath="/vault-a">
        <DateFormatConsumer index={1} />
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('row-1')).toHaveTextContent('YYYY-MM-DD|12h')
    })
    expect(commands.settingsGetGroup).toHaveBeenCalledTimes(2)
  })
})
