import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import { TabPersistenceManager } from '@/components/app-managers'
import { useTabs } from '@/contexts/tabs'
import { tabStateStorageKey } from '@/contexts/tabs/persistence'
import { serializeTabState } from '@/contexts/tabs/persistence/serialization'
import { SavedSettingsTabProvider } from '@/contexts/tabs/saved-settings-provider'
import type { Tab, TabSystemState } from '@/contexts/tabs/types'

// Main holds a link that started the app until the page's listener takes it, which it does the
// moment it subscribes.
vi.mock('@/services/deep-link-service', () => ({
  onDeepLinkOpenRequested: (callback: (url: string) => void) => {
    queueMicrotask(() => callback('memry://note/linked'))
    return () => undefined
  }
}))
vi.mock('@/components/updater/update-release-notes-tab-opener', () => ({
  UpdateReleaseNotesTabOpener: () => null
}))

const VAULT = '/vaults/deep-link'

const noteTab = (id: string): Tab => ({
  id,
  type: 'note',
  title: id,
  icon: 'file-text',
  path: `/notes/${id}`,
  entityId: id,
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  openedAt: 1,
  lastAccessedAt: 1
})

const renders: TabSystemState[] = []
const latest = (): TabSystemState | undefined => renders.at(-1)

function Probe(): null {
  renders.push(useTabs().state)
  return null
}

const activeEntity = (state: TabSystemState | undefined): string | undefined => {
  const group = state?.tabGroups[state.activeGroupId]
  return group?.tabs.find((tab) => tab.id === group.activeTabId)?.entityId
}

const entities = (state: TabSystemState | undefined): (string | undefined)[] =>
  Object.values(state?.tabGroups ?? {}).flatMap((group) => group.tabs.map((tab) => tab.entityId))

beforeEach(() => {
  renders.length = 0
  localStorage.clear()
  window.api.onSettingsChanged = vi.fn(() => vi.fn())
  window.api.settings.getFeaturesSettings = vi.fn().mockResolvedValue({})
  window.api.settings.getTabSettings = vi
    .fn()
    .mockResolvedValue({ restoreSessionOnStart: true, tabCloseButton: 'hover' })
})

// RESTORE_SESSION replaces the whole tab state, so a link opened before the restore lands is
// wiped and the app shows the previous session instead of the item (#4863).
it('a link that started the app stays open over the restored session', async () => {
  localStorage.setItem(
    tabStateStorageKey(VAULT),
    JSON.stringify(
      serializeTabState({
        tabGroups: {
          main: {
            id: 'main',
            tabs: [noteTab('previous')],
            activeTabId: 'previous',
            isActive: true,
            back: [],
            forward: []
          }
        },
        layout: { type: 'leaf', tabGroupId: 'main' },
        activeGroupId: 'main',
        settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' },
        recentlyClosed: []
      })
    )
  )

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SavedSettingsTabProvider>
        <TabPersistenceManager vaultPath={VAULT}>
          <Probe />
        </TabPersistenceManager>
      </SavedSettingsTabProvider>
    </QueryClientProvider>
  )

  await waitFor(() => expect(entities(latest())).toContain('previous'))
  await waitFor(() => expect(activeEntity(latest())).toBe('linked'))
})
