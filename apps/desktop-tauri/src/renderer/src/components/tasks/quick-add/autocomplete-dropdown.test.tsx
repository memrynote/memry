import { render, screen } from '@testing-library/react'
import { getI18n } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { AutocompleteDropdown, type AutocompleteType } from './autocomplete-dropdown'

const options = [{ value: 'a', label: 'Option A' }]

describe('AutocompleteDropdown header', () => {
  beforeAll(() => {
    // jsdom has no layout, so it lacks scrollIntoView.
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(async () => {
    await getI18n().changeLanguage('en')
  })

  it.each<[NonNullable<AutocompleteType>, string]>([
    ['date', 'Son tarih'],
    ['priority', 'Öncelik'],
    ['project', 'Proje'],
    ['note', 'Not bağla']
  ])('labels the %s header and listbox in the active locale', async (type, label) => {
    await getI18n().changeLanguage('tr')
    render(
      <AutocompleteDropdown type={type} options={options} onSelect={vi.fn()} onClose={vi.fn()} />
    )

    expect(screen.getByRole('listbox', { name: label })).toBeInTheDocument()
    expect(screen.getByText(label)).toBeInTheDocument()
    expect(screen.queryByText(/Due Date|Priority|Project|Link a note/)).not.toBeInTheDocument()
  })
})
