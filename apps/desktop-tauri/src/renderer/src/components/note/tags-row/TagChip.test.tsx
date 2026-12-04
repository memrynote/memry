import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TagChip, type Tag } from './TagChip'

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

const tag: Tag = { id: 'tag-1', name: 'react', color: 'blue' }

const renderChip = (ui: React.ReactElement) =>
  render(<I18nextProvider i18n={i18nEn}>{ui}</I18nextProvider>)

describe('TagChip remove control', () => {
  it('removes the tag from the keyboard without a mouse hover', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    renderChip(<TagChip tag={tag} onRemove={onRemove} />)

    await user.tab()
    const remove = screen.getByRole('button', { name: /remove tag: react/i })
    expect(remove).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(onRemove).toHaveBeenCalledWith('tag-1')
  })

  it('renders no remove control when disabled', () => {
    renderChip(<TagChip tag={tag} onRemove={vi.fn()} disabled />)

    expect(screen.queryByRole('button', { name: /remove tag/i })).not.toBeInTheDocument()
  })
})
