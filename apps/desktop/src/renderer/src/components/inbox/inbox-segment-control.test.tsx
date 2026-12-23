import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { InboxSegmentControl, type InboxView } from './inbox-segment-control'

describe('InboxSegmentControl arrow keys', () => {
  let i18n: I18nInstance

  beforeAll(async () => {
    i18n = await createRendererI18n({ locale: 'en' })
    // jsdom does not inherit `direction`; a browser carries <html dir> down to the tablist.
    const inherit = document.createElement('style')
    inherit.textContent = "[dir='rtl'] * { direction: rtl; }"
    document.head.append(inherit)
  })

  afterEach(() => {
    document.documentElement.removeAttribute('dir')
  })

  function pressOnTab(value: InboxView, key: string): ReturnType<typeof vi.fn> {
    const onChange = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <InboxSegmentControl value={value} onChange={onChange} />
      </I18nextProvider>
    )
    const tab = screen.getByRole('tab', { selected: true })
    tab.focus()
    fireEvent.keyDown(tab, { key })
    return onChange
  }

  it('moves to the next tab on ArrowRight in LTR', () => {
    expect(pressOnTab('inbox', 'ArrowRight')).toHaveBeenCalledWith('archived')
  })

  it('moves to the next tab on ArrowLeft in RTL, where the next tab sits to the left', () => {
    document.documentElement.dir = 'rtl'
    expect(pressOnTab('inbox', 'ArrowLeft')).toHaveBeenCalledWith('archived')
  })

  it('moves to the previous tab on ArrowRight in RTL and wraps around', () => {
    document.documentElement.dir = 'rtl'
    expect(pressOnTab('inbox', 'ArrowRight')).toHaveBeenCalledWith('insights')
  })
})
