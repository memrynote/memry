import { commands, events } from '../../../generated/bindings'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { isExcludedPath, useIsNoteExcluded } from './excluded-notes-store'

describe('excluded-notes-store (#3530)', () => {
  // The pattern cases of main's `WatchFilter::excludes` (`vault/watch/filter.rs`), which refuses
  // the writes. A hidden name or the root attachments folder is not a pattern: the app writes
  // there (a `.journal` journal folder).
  it('decides a path by the exclude patterns as main does', () => {
    const patterns = ['node_modules', 'vendor/cache']
    for (const path of [
      'node_modules/p/readme.md',
      'a/node_modules/x.md',
      'vendor/cache/x.md',
      'a/vendor/cache/deep/x.md'
    ]) {
      expect(isExcludedPath(path, patterns), path).toBe(true)
    }
    for (const path of [
      '.journal/2025-01-02.md',
      'notes/.hidden.md',
      'attachments/a.png',
      'notes/a.md',
      'notes/attachments/b.md',
      'vendor/other.md',
      'node_modules_not.md'
    ]) {
      expect(isExcludedPath(path, patterns), path).toBe(false)
    }
  })

  it("loads the vault's patterns and follows every change", async () => {
    const config = {
      excludePatterns: ['archive'],
      defaultNoteFolder: 'notes',
      journalFolder: '.journal',
      journalDateFormat: 'yyyy-MM-dd',
      attachmentsFolder: 'attachments',
      journalShowInSidebar: false
    }
    vi.mocked(commands.vaultGetConfig).mockResolvedValue(config)
    const archived = renderHook(() => useIsNoteExcluded('archive/old.md'))
    const kept = renderHook(() => useIsNoteExcluded('notes/new.md'))
    const none = renderHook(() => useIsNoteExcluded(null))

    await waitFor(() => expect(archived.result.current).toBe(true))
    expect(kept.result.current).toBe(false)
    expect(none.result.current).toBe(false)

    act(() => {
      const [handler] = vi.mocked(events.vaultConfigChangedEvent.listen).mock.calls[0]
      handler({
        event: 'vault-config-changed-event',
        id: 1,
        payload: { ...config, excludePatterns: ['notes'] }
      })
    })
    await waitFor(() => expect(archived.result.current).toBe(false))
    expect(kept.result.current).toBe(true)
  })
})
