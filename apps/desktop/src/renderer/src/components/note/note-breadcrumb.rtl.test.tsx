/**
 * The parent-folder button's chevron points back toward the parent, which sits
 * at the inline start. In RTL the start is on the right, so the icon mirrors.
 */

import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TabProvider } from '@/contexts/tabs'
import { NoteBreadcrumb } from './note-breadcrumb'

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { openPagesInNewTab: false } })
}))

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

describe('note breadcrumb in RTL', () => {
  it('mirrors the parent-folder chevron', () => {
    render(
      <div dir="rtl">
        <I18nextProvider i18n={i18nEn}>
          <NoteBreadcrumb notePath="notes/Projects/Plan.md" noteTitle="Plan" />
        </I18nextProvider>
      </div>,
      { wrapper: TabProvider }
    )

    const back = screen.getByRole('button', {
      name: i18nEn.t('notes:editor.breadcrumb.parentFolderAria')
    })
    expect(back.querySelector('svg')).toHaveClass('rtl:rotate-180')
  })
})
