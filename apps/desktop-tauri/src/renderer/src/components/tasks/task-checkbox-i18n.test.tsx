import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TaskCheckbox } from './task-badges'

describe('TaskCheckbox i18n', () => {
  let i18nEn: I18nInstance
  let i18nTr: I18nInstance

  beforeAll(async () => {
    i18nEn = await createRendererI18n({ locale: 'en' })
    i18nTr = await createRendererI18n({ locale: 'tr' })
  })

  it('names the toggle with the English complete and uncomplete actions', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18nEn}>
        <TaskCheckbox checked={false} onChange={() => {}} />
      </I18nextProvider>
    )
    expect(screen.getByRole('button', { name: 'Mark complete' })).toBeInTheDocument()

    rerender(
      <I18nextProvider i18n={i18nEn}>
        <TaskCheckbox checked onChange={() => {}} />
      </I18nextProvider>
    )
    expect(screen.getByRole('button', { name: 'Mark incomplete' })).toBeInTheDocument()
  })

  it('names the toggle in Turkish under the tr locale', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18nTr}>
        <TaskCheckbox checked={false} onChange={() => {}} />
      </I18nextProvider>
    )
    expect(screen.getByRole('button', { name: 'Tamamla' })).toBeInTheDocument()

    rerender(
      <I18nextProvider i18n={i18nTr}>
        <TaskCheckbox checked onChange={() => {}} />
      </I18nextProvider>
    )
    expect(screen.getByRole('button', { name: 'Tamamlanmadı olarak işaretle' })).toBeInTheDocument()
  })
})
