import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { createRendererI18n, type I18nInstance } from '@memry/i18n/renderer'

import { PriorityPanel } from './priority-panel'
import type { Task } from '@/data/task-model'

// Real i18n instance (no key-echo stub): the panel's labels come from the
// `tasks` locale through `priorityConfig`, and the back button's name from
// `common`, so only a real locale proves neither is hard-coded English.
let i18n: I18nInstance

beforeAll(async () => {
  i18n = await createRendererI18n({ locale: 'en' })
})

const renderPanel = async (
  locale: 'en' | 'de',
  searchQuery = '',
  onGoBack: () => void = vi.fn()
): Promise<void> => {
  await i18n.changeLanguage(locale)
  render(
    <I18nextProvider i18n={i18n}>
      <PriorityPanel
        searchQuery={searchQuery}
        onSearchChange={vi.fn()}
        selectedPriorities={[]}
        onTogglePriority={vi.fn()}
        onClose={vi.fn()}
        onGoBack={onGoBack}
        tasks={[{ priority: 'urgent' } as Task]}
      />
    </I18nextProvider>
  )
}

describe('PriorityPanel', () => {
  it('shows the priority labels of the active locale', async () => {
    await renderPanel('de')
    expect(screen.getByText('Dringend')).toBeInTheDocument()
    expect(screen.getByText('Keine Priorität')).toBeInTheDocument()
    expect(screen.queryByText('Urgent')).not.toBeInTheDocument()
  })

  it('searches the translated labels, not the English ones', async () => {
    await renderPanel('de', 'Dring')
    expect(screen.getByText('Dringend')).toBeInTheDocument()
    expect(screen.queryByText('Hoch')).not.toBeInTheDocument()
  })

  it('finds urgent by "Urg" through the English locale label', async () => {
    await renderPanel('en', 'Urg')
    expect(screen.getByText('Urgent')).toBeInTheDocument()
    expect(screen.queryByText('High')).not.toBeInTheDocument()
  })

  it('names the back button and calls onGoBack from it', async () => {
    const onGoBack = vi.fn()
    await renderPanel('en', '', onGoBack)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(onGoBack).toHaveBeenCalledTimes(1)
  })

  it('names the back button in the active locale', async () => {
    await renderPanel('de')
    expect(screen.getByRole('button', { name: 'Zurück' })).toBeInTheDocument()
  })
})
