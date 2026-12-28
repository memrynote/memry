import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import {
  DEFAULT_FOLDER_VIRTUALIZE_THRESHOLD,
  DefaultNoteFolderPicker
} from './default-note-folder-picker'

let i18n: I18nInstance

beforeAll(async () => {
  i18n = await createRendererI18n({ locale: 'en' })
})

beforeEach(() => {
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn()
  }
})

const makeFolders = (count: number) =>
  Array.from({ length: count }, (_, idx) => ({
    path: `Area/Folder-${String(idx).padStart(3, '0')}`
  }))

function renderPicker(props: Parameters<typeof DefaultNoteFolderPicker>[0]) {
  return render(
    <I18nextProvider i18n={i18n}>
      <DefaultNoteFolderPicker {...props} />
    </I18nextProvider>
  )
}

describe('DefaultNoteFolderPicker', () => {
  it('renders non-virtualized below threshold, selects folder or root, and preserves missing saved folder', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()

    const { rerender } = renderPicker({
      value: 'Archived/Legacy',
      folders: [{ path: 'Inbox' }, { path: 'Work' }],
      onSelect
    })

    const trigger = screen.getByRole('combobox', { name: 'Default location' })
    expect(trigger).toHaveTextContent('/Archived/Legacy')

    await user.click(trigger)
    expect(screen.queryByTestId('default-folder-picker-virtual')).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: '/Archived/Legacy' })).toHaveAttribute(
      'aria-selected',
      'true'
    )

    await user.click(screen.getByRole('option', { name: '/Work' }))
    expect(onSelect).toHaveBeenCalledWith('Work')

    rerender(
      <I18nextProvider i18n={i18n}>
        <DefaultNoteFolderPicker
          value="Work"
          folders={[{ path: 'Inbox' }, { path: 'Work' }]}
          onSelect={onSelect}
        />
      </I18nextProvider>
    )

    await user.click(screen.getByRole('combobox', { name: 'Default location' }))
    await user.click(screen.getByRole('option', { name: '/' }))
    expect(onSelect).toHaveBeenCalledWith('')
  })

  it('stays disabled when vault config is unavailable', () => {
    renderPicker({
      value: '',
      folders: [{ path: 'Inbox' }],
      disabled: true,
      onSelect: vi.fn()
    })

    expect(screen.getByRole('combobox', { name: 'Default location' })).toBeDisabled()
  })

  it('virtualizes large folder lists, pins off-screen selected folder, supports search and keyboard nav', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const folders = makeFolders(DEFAULT_FOLDER_VIRTUALIZE_THRESHOLD + 200)
    const selectedPath = folders[180].path

    renderPicker({
      value: selectedPath,
      folders,
      onSelect
    })

    await user.click(screen.getByRole('combobox', { name: 'Default location' }))

    const virtualList = await screen.findByTestId('default-folder-picker-virtual')
    expect(virtualList).toBeInTheDocument()
    expect(screen.getAllByRole('option').length).toBeLessThan(35)

    const pinned = document.querySelector<HTMLButtonElement>(
      `button[data-folder-value="${selectedPath}"]`
    )
    expect(pinned).not.toBeNull()
    expect(pinned).toHaveAttribute('aria-selected', 'true')

    // Keyboard Home/End navigates across off-screen folders.
    pinned!.focus()
    fireEvent.keyDown(pinned!, { key: 'Home' })
    await waitFor(() => {
      const rootBtn = document.querySelector<HTMLButtonElement>(
        'button[data-folder-value="__root__"]'
      )
      expect(document.activeElement).toBe(rootBtn)
    })

    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    const lastPath = folders[folders.length - 1].path
    await waitFor(() => {
      const lastBtn = document.querySelector<HTMLButtonElement>(
        `button[data-folder-value="${lastPath}"]`
      )
      expect(document.activeElement).toBe(lastBtn)
    })

    // Search narrows below threshold, exits virtual mode, and selects cleanly.
    const searchInput = screen.getByPlaceholderText('Search folders...')
    await user.type(searchInput, 'Folder-123')
    expect(screen.queryByTestId('default-folder-picker-virtual')).not.toBeInTheDocument()

    const match = screen.getByRole('option', { name: '/Area/Folder-123' })
    await user.click(match)
    expect(onSelect).toHaveBeenCalledWith('Area/Folder-123')
  })

  it('shows empty state when search matches no folders', async () => {
    const user = userEvent.setup()
    renderPicker({
      value: '',
      folders: makeFolders(60),
      onSelect: vi.fn()
    })

    await user.click(screen.getByRole('combobox', { name: 'Default location' }))
    await user.type(screen.getByPlaceholderText('Search folders...'), 'does-not-exist')
    expect(screen.getByText('No folders found')).toBeInTheDocument()
  })
})
