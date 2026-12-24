import { commands, type Value } from '../../../generated/bindings'
import * as settings from '@/services/settings-service'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useGeneralSettings } from './use-general-settings'
import { useEditorSettings } from './use-editor-settings'
import { useJournalSettings } from './use-journal-settings'
import { useTabPreferences } from './use-tab-preferences'
import { useInboxPreferences } from './use-inbox-preferences'
import { useKeyboardSettings } from './use-keyboard-settings'
import { useNoteEditorSettings } from './use-note-editor-settings'
import { useCalendarPreferences } from './use-calendar-preferences'

type SettingsChange = { key: string; value: unknown }

/**
 * `settings:changed` is broadcast to every window including the writer's, and
 * that echo cannot be suppressed at the sender (#1063) — a single window holds
 * many independent instances of the same settings hook and only the one that
 * issued the write applies it optimistically, so the rest converge through the
 * echo. Each subscriber therefore has to make the echo free when it carries
 * nothing new, by merging through `mergeSettingsPatch` so an unchanged payload
 * returns the previous state object and React bails out.
 *
 * Every settings-group hook is checked here rather than only the one that
 * happens to have a test file, because the regression is per-subscriber: a hook
 * that goes back to `{ ...prev, ...value }` re-renders its consumers on every
 * sync apply again, silently.
 */

interface SettingsCase {
  name: string
  key: string
  loaded: Record<string, Value>
  change: Record<string, unknown>
  render: () => { settings: object; isLoading: boolean }
  field: string
  expected: unknown
}

const CASES: SettingsCase[] = [
  {
    name: 'useGeneralSettings',
    key: 'general',
    loaded: { theme: 'dark', fontSize: 14, language: 'en' },
    change: { theme: 'light' },
    render: useGeneralSettings,
    field: 'theme',
    expected: 'light'
  },
  {
    name: 'useEditorSettings',
    key: 'editor',
    loaded: { width: 'normal', toolbarMode: 'floating', spellCheck: false },
    change: { width: 'full' },
    render: useEditorSettings,
    field: 'width',
    expected: 'full'
  },
  {
    name: 'useJournalSettings',
    key: 'journal',
    loaded: {
      defaultTemplate: null,
      showSchedule: true,
      showTasks: true,
      showAIConnections: true,
      showStatsFooter: false
    },
    change: { showTasks: false },
    render: useJournalSettings,
    field: 'showTasks',
    expected: false
  },
  {
    name: 'useTabPreferences',
    key: 'tabs',
    loaded: { restoreSessionOnStart: true, tabCloseButton: 'hover' },
    change: { tabCloseButton: 'always' },
    render: useTabPreferences,
    field: 'tabCloseButton',
    expected: 'always'
  },
  {
    name: 'useInboxPreferences',
    key: 'inbox',
    loaded: { reviewReminderEnabled: false, reviewReminderTime: '09:00' },
    change: { reviewReminderTime: '18:30' },
    render: useInboxPreferences,
    field: 'reviewReminderTime',
    expected: '18:30'
  },
  {
    name: 'useKeyboardSettings',
    key: 'keyboard',
    loaded: { overrides: {}, globalCapture: null },
    change: { globalCapture: 'CommandOrControl+Shift+K' },
    render: useKeyboardSettings,
    field: 'globalCapture',
    expected: 'CommandOrControl+Shift+K'
  },
  {
    name: 'useNoteEditorSettings',
    key: 'noteEditor',
    loaded: { toolbarMode: 'floating' },
    change: { toolbarMode: 'fixed' },
    render: useNoteEditorSettings,
    field: 'toolbarMode',
    expected: 'fixed'
  },
  {
    name: 'useCalendarPreferences',
    key: 'calendar',
    loaded: { dayCellClickBehavior: 'journal', calendarPageClickOverride: 'calendar' },
    change: { dayCellClickBehavior: 'calendar' },
    render: useCalendarPreferences,
    field: 'dayCellClickBehavior',
    expected: 'calendar'
  }
]

describe('settings:changed echo dedupe (#1063)', () => {
  let settingsChangedListener: ((event: SettingsChange) => void) | null

  beforeEach(() => {
    settingsChangedListener = null
    const capture = (cb: (event: SettingsChange) => void): (() => void) => {
      settingsChangedListener = cb
      return () => {
        settingsChangedListener = null
      }
    }
    vi.spyOn(settings, 'onSettingsChanged').mockImplementation(capture)
  })

  const mountLoaded = async (
    testCase: SettingsCase
  ): Promise<ReturnType<typeof renderHook<{ settings: object; isLoading: boolean }, void>>> => {
    vi.mocked(commands.settingsGetGroup).mockImplementation(async (key) => {
      if (key !== testCase.key) throw new Error('Unexpected group: ' + key)
      return { ...testCase.loaded }
    })

    const rendered = renderHook(() => testCase.render())
    await waitFor(() => {
      expect(rendered.result.current.isLoading).toBe(false)
    })
    expect(commands.settingsGetGroup).toHaveBeenCalledWith(testCase.key)
    return rendered
  }

  for (const testCase of CASES) {
    // oxlint-disable-next-line vitest/valid-title -- title comes from vector/fixture data typed as string; the rule is not type-aware
    describe(testCase.name, () => {
      it('keeps state identity when the unchanged group is echoed back', async () => {
        const { result } = await mountLoaded(testCase)

        const before = result.current.settings

        act(() => {
          // The sync-apply path re-broadcasts the whole merged group on every
          // applied settings item, not only the fields that differ.
          settingsChangedListener!({ key: testCase.key, value: { ...testCase.loaded } })
        })

        expect(result.current.settings).toBe(before)
      })

      it('still applies an echo that genuinely differs', async () => {
        const { result } = await mountLoaded(testCase)

        act(() => {
          settingsChangedListener!({ key: testCase.key, value: { ...testCase.change } })
        })

        expect(result.current.settings).toHaveProperty(testCase.field, testCase.expected)
      })

      it('ignores events for other settings groups', async () => {
        const { result } = await mountLoaded(testCase)

        const before = result.current.settings

        act(() => {
          settingsChangedListener!({ key: 'some-other-group', value: { anything: true } })
        })

        expect(result.current.settings).toBe(before)
      })
    })
  }
})
