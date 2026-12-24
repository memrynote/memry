import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { createRendererI18n, type I18nInstance } from '@memry/i18n/renderer'

import { FilterFooter } from './filter-footer'

let i18n: I18nInstance

beforeAll(async () => {
  i18n = await createRendererI18n({ locale: 'de' })
})

const renderFooter = (props: Partial<Parameters<typeof FilterFooter>[0]> = {}): void => {
  render(
    <I18nextProvider i18n={i18n}>
      <FilterFooter onClear={vi.fn()} onApply={vi.fn()} {...props} />
    </I18nextProvider>
  )
}

describe('FilterFooter', () => {
  it('labels Apply and Clear in the active locale by default', () => {
    renderFooter()
    expect(screen.getByRole('button', { name: 'Anwenden' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Löschen' })).toBeInTheDocument()
    expect(screen.queryByText('Apply')).not.toBeInTheDocument()
    expect(screen.queryByText('Clear')).not.toBeInTheDocument()
  })

  it('keeps caller-provided labels', () => {
    renderFooter({ applyLabel: 'Go', clearLabel: 'Reset' })
    expect(screen.getByRole('button', { name: 'Go' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument()
  })
})
