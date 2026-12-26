import { commands } from '../../../../generated/bindings'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useTabs } from './context'
import { useTabSessionPersistence } from './persistence/hooks'
import { serializeTabState } from './persistence/serialization'
import { SavedSettingsTabProvider } from './saved-settings-provider'
import type { PersistedTabState, TabStorage } from './persistence/types'
import type { Tab, TabSettings, TabSystemState } from './types'

// "Restore session on start" is a saved setting (#6765). The launch decides from it whether the
// stored session comes back, so the open vault's tab state (App.tsx) is built from the saved
// value, not the default, before anything renders under the provider.

const noteTab = (id: string, isPinned: boolean): Tab => ({
  id,
  type: 'note',
  title: id,
  icon: 'file-text',
  path: `/note/${id}`,
  entityId: id,
  isPinned,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: 1,
  lastAccessedAt: 1
})

const previousSession = (): PersistedTabState =>
  serializeTabState({
    recentlyClosed: [],
    tabGroups: {
      main: {
        id: 'main',
        tabs: [noteTab('Pinned Note', true), noteTab('Open Note', false)],
        activeTabId: 'Open Note',
        isActive: true,
        back: [],
        forward: []
      }
    },
    layout: { type: 'leaf', tabGroupId: 'main' },
    activeGroupId: 'main',
    settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' }
  })

const memoryStorage = (persisted: PersistedTabState): TabStorage => ({
  load: vi.fn().mockResolvedValue(persisted),
  save: vi.fn().mockResolvedValue(undefined),
  clear: vi.fn().mockResolvedValue(undefined)
})

let renders: TabSystemState[] = []

function Launch({ storage }: { storage: TabStorage }): null {
  const { state } = useTabs()
  renders.push(state)
  useTabSessionPersistence({ storage, debounceMs: 60_000 })
  return null
}

const titles = (state: TabSystemState): string[] =>
  Object.values(state.tabGroups).flatMap((group) => group.tabs.map((tab) => tab.title))

function launch(saved: TabSettings, storage: TabStorage): void {
  vi.mocked(commands.settingsGetGroup).mockImplementation(async (group) =>
    group === 'tabs' ? { ...saved } : {}
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree: ReactNode = (
    <QueryClientProvider client={client}>
      <SavedSettingsTabProvider>
        <Launch storage={storage} />
      </SavedSettingsTabProvider>
    </QueryClientProvider>
  )
  render(tree)
}

beforeEach(() => {
  renders = []
})

describe('launch with "Restore session on start"', () => {
  it('off: opens the pinned tabs and not the rest of the previous session', async () => {
    const storage = memoryStorage(previousSession())
    launch({ restoreSessionOnStart: false, tabCloseButton: 'hover' }, storage)

    await waitFor(() => expect(titles(renders[renders.length - 1])).toContain('Pinned Note'))
    const last = renders[renders.length - 1]
    expect(titles(last)).not.toContain('Open Note')
    // No render under the provider ever saw the default "on": the decision is made from the
    // saved value from the first render.
    expect(renders.every((state) => state.settings.restoreSessionOnStart === false)).toBe(true)
    expect(renders.some((state) => titles(state).includes('Open Note'))).toBe(false)
  })

  it('on: restores the whole previous session', async () => {
    const storage = memoryStorage(previousSession())
    launch({ restoreSessionOnStart: true, tabCloseButton: 'hover' }, storage)

    await waitFor(() => expect(titles(renders[renders.length - 1])).toContain('Open Note'))
    expect(titles(renders[renders.length - 1])).toContain('Pinned Note')
  })

  it('an unreadable setting keeps the default and restores the session', async () => {
    const storage = memoryStorage(previousSession())
    vi.mocked(commands.settingsGetGroup).mockImplementation(async (group) => {
      if (group === 'tabs') throw new Error('ipc down')
      return {}
    })
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <SavedSettingsTabProvider>
          <Launch storage={storage} />
        </SavedSettingsTabProvider>
      </QueryClientProvider>
    )

    await waitFor(() => expect(titles(renders[renders.length - 1])).toContain('Open Note'))
  })
})
