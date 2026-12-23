/**
 * useInboxNotifications tests
 *
 * These drive the REAL i18n instance (no `t: (key) => key` stub), because the
 * bug being guarded here is precisely that the copy never reached the
 * catalogue: a stubbed `t` would happily "pass" against hard-coded English.
 * The German case is the one that actually discriminates — before the fix the
 * hook emitted English no matter what locale was mounted.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import type { InboxSnoozeDueEvent, SnoozeDueItem } from '../../../generated/bindings'
import { useInboxNotifications } from './use-inbox-notifications'

const { toastInfo, notificationShow, notificationPermission, listen } = vi.hoisted(() => ({
  toastInfo: vi.fn(),
  notificationShow: vi.fn(),
  notificationPermission: vi.fn(),
  listen: vi.fn()
}))

// The Rust snooze pass's event, as the generated bindings deliver it, and the
// notification commands the hook must leave alone.
vi.mock('../../../generated/bindings', () => ({
  commands: { notificationShow, notificationPermission },
  events: { inboxSnoozeDueEvent: { listen } }
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    info: toastInfo,
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
    promise: vi.fn(),
    custom: vi.fn()
  }),
  Toaster: () => null
}))

// German copy for the toast. It only exists in this test: the repo convention
// is to land new keys in `en` and bulk-translate later, so shipping a
// hand-rolled `de` string would jump that queue.
const GERMAN_SNOOZE_DUE = {
  snoozeDue: {
    toast:
      '{count, plural, =1 {„{itemTitle}“ ist zurück aus dem Schlummer} other {# zurückgestellte Einträge sind zurück}}'
  }
}

let i18nEn: I18nInstance
let i18nDe: I18nInstance

let snoozeDue: ((event: InboxSnoozeDueEvent) => void) | null = null
const unsubscribe = vi.fn()

function item(id: string, title: string): SnoozeDueItem {
  return { id, title } as SnoozeDueItem
}

function due(items: SnoozeDueItem[]): InboxSnoozeDueEvent {
  return { count: items.length, items }
}

function mountWith(i18n: I18nInstance): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  renderHook(() => useInboxNotifications(), {
    wrapper: ({ children }) => (
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </I18nextProvider>
    )
  })
}

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
  i18nDe = await createRendererI18n({ locale: 'de' })
  i18nDe.addResourceBundle('de', 'inbox', GERMAN_SNOOZE_DUE, true, true)
})

beforeEach(() => {
  snoozeDue = null
  toastInfo.mockClear()
  notificationShow.mockReset()
  notificationShow.mockResolvedValue(null)
  notificationPermission.mockReset()
  notificationPermission.mockResolvedValue('granted')
  unsubscribe.mockClear()
  listen.mockReset()
  listen.mockImplementation(
    async (handler: (received: { payload: InboxSnoozeDueEvent }) => void) => {
      snoozeDue = (event) => handler({ payload: event })
      return unsubscribe
    }
  )
})

describe('useInboxNotifications', () => {
  it('names the single resurfaced item in its toast and raises no banner of its own', async () => {
    mountWith(i18nEn)
    snoozeDue?.(due([item('a', 'Quarterly review')]))

    expect(toastInfo).toHaveBeenCalledWith('"Quarterly review" is back from snooze')
    // The Rust snooze pass raises the one OS banner; a mounted page must not add another.
    await Promise.resolve()
    expect(notificationPermission).not.toHaveBeenCalled()
    expect(notificationShow).not.toHaveBeenCalled()
  })

  it('summarizes several resurfaced items through the ICU plural forms', () => {
    mountWith(i18nEn)
    snoozeDue?.(due([item('a', 'One'), item('b', 'Two'), item('c', 'Three')]))

    expect(toastInfo).toHaveBeenCalledWith('3 snoozed items are back')
    expect(notificationShow).not.toHaveBeenCalled()
  })

  it('renders the active locale, not English, when the catalogue has a translation', () => {
    mountWith(i18nDe)
    snoozeDue?.(due([item('a', 'Quartalsbericht')]))
    expect(toastInfo).toHaveBeenCalledWith('„Quartalsbericht“ ist zurück aus dem Schlummer')

    toastInfo.mockClear()
    snoozeDue?.(due([item('a', 'Eins'), item('b', 'Zwei')]))
    expect(toastInfo).toHaveBeenCalledWith('2 zurückgestellte Einträge sind zurück')
  })

  it('resubscribes on a language change', async () => {
    const i18n = await createRendererI18n({ locale: 'en' })
    mountWith(i18n)

    expect(listen).toHaveBeenCalledTimes(1)

    await act(async () => {
      await i18n.changeLanguage('de')
    })

    // The listener re-registers so the copy follows the new language.
    expect(listen).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1))
  })
})
