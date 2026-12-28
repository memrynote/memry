import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { CUSTOM_ICON_VIRTUALIZE_THRESHOLD, CustomIconGrid } from './CustomIconGrid'

const { add, addFromUrl, deleteIcon, renameIcon, iconsState } = vi.hoisted(() => ({
  add: vi.fn(),
  addFromUrl: vi.fn(),
  deleteIcon: vi.fn(),
  renameIcon: vi.fn(),
  iconsState: { current: [] as Array<{ id: string; name: string; url: string }> }
}))

vi.mock('@/lib/custom-icons-store', () => ({
  useCustomIcons: () => iconsState.current,
  refreshCustomIcons: vi.fn(async () => {})
}))

vi.mock('@/services/custom-icons-service', () => ({
  customIconsService: {
    add,
    addFromUrl,
    delete: deleteIcon,
    rename: renameIcon
  }
}))

let i18n: I18nInstance

beforeAll(async () => {
  i18n = await createRendererI18n({ locale: 'en' })
})

beforeEach(() => {
  vi.clearAllMocks()
  iconsState.current = []
  addFromUrl.mockResolvedValue({ id: 'icon-1' })
  deleteIcon.mockResolvedValue(undefined)
  renameIcon.mockResolvedValue(undefined)
})

const makeIcons = (count: number) =>
  Array.from({ length: count }, (_, idx) => {
    const padded = String(idx).padStart(3, '0')
    return {
      id: `icon-${padded}`,
      name: `Badge ${padded}`,
      url: `asset://localhost/icons/icon-${padded}.png`
    }
  })

const renderGrid = (onSelect = vi.fn()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <CustomIconGrid onSelect={onSelect} />
    </I18nextProvider>
  )

describe('CustomIconGrid link input', () => {
  it('hands the link to the download command and clears the field', async () => {
    const user = userEvent.setup()
    renderGrid()

    const input = screen.getByLabelText('Image link')
    await user.type(input, 'https://example.com/star.png{Enter}')

    await waitFor(() => expect(addFromUrl).toHaveBeenCalledWith('https://example.com/star.png'))
    await waitFor(() => expect(input).toHaveValue(''))
  })

  it('shows the failure and keeps the link so it can be retried', async () => {
    addFromUrl.mockRejectedValue(new Error('That image could not be downloaded.'))
    const user = userEvent.setup()
    renderGrid()

    const input = screen.getByLabelText('Image link')
    await user.type(input, 'https://example.com/gone.png')
    await user.click(screen.getByLabelText('Download this image'))

    expect(await screen.findByText('That image could not be downloaded.')).toBeInTheDocument()
    expect(input).toHaveValue('https://example.com/gone.png')
  })

  it('ignores an empty field', async () => {
    const user = userEvent.setup()
    renderGrid()

    await user.type(screen.getByLabelText('Image link'), '   {Enter}')

    expect(addFromUrl).not.toHaveBeenCalled()
  })
})

describe('CustomIconGrid upload', () => {
  it('refuses a file over 2 MB before reading it', async () => {
    const user = userEvent.setup()
    const { container } = renderGrid()
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' })

    await user.upload(container.querySelector('input[type="file"]') as HTMLInputElement, big)

    expect(
      await screen.findByText('That image is too large. Pick a file under 2 MB.')
    ).toBeInTheDocument()
    expect(add).not.toHaveBeenCalled()
  })
})

describe('CustomIconGrid virtualization', () => {
  it('renders all icons without a virtualizer at or below threshold', () => {
    iconsState.current = makeIcons(CUSTOM_ICON_VIRTUALIZE_THRESHOLD)
    const { container } = renderGrid()

    expect(screen.queryByTestId('custom-icon-list-virtual')).not.toBeInTheDocument()
    expect(container.querySelectorAll('li')).toHaveLength(CUSTOM_ICON_VIRTUALIZE_THRESHOLD)
  })

  it('caps DOM nodes above threshold, supports keyboard nav, select, rename, delete, and search reset', async () => {
    iconsState.current = makeIcons(250)
    const onSelect = vi.fn()
    const { container } = renderGrid(onSelect)

    const virtualList = screen.getByTestId('custom-icon-list-virtual')
    expect(virtualList).toBeInTheDocument()
    expect(virtualList.querySelectorAll('li').length).toBeLessThan(30)
    expect(virtualList.querySelectorAll('img').length).toBeLessThan(30)

    // Keyboard End/Home navigates to off-screen icons and selects them.
    const firstBtn = container.querySelector<HTMLButtonElement>(
      'button[data-custom-icon-id="icon-000"]'
    )
    expect(firstBtn).not.toBeNull()
    firstBtn!.focus()

    fireEvent.keyDown(firstBtn!, { key: 'End' })
    const lastBtn = container.querySelector<HTMLButtonElement>(
      'button[data-custom-icon-id="icon-249"]'
    )
    expect(lastBtn).not.toBeNull()
    expect(document.activeElement).toBe(lastBtn)

    fireEvent.click(lastBtn!)
    expect(onSelect).toHaveBeenCalledWith('icon-249')

    // Rename and delete actions work on virtualized rows.
    fireEvent.keyDown(lastBtn!, { key: 'Home' })
    const firstRenameBtn = screen.getByLabelText('Rename Badge 000')
    fireEvent.click(firstRenameBtn)
    const renameInput = screen.getByLabelText('Icon name')
    fireEvent.change(renameInput, { target: { value: 'Star' } })
    fireEvent.keyDown(renameInput, { key: 'Enter' })
    await waitFor(() => expect(renameIcon).toHaveBeenCalledWith('icon-000', 'Star'))

    fireEvent.click(screen.getByLabelText('Delete Badge 000'))
    await waitFor(() => expect(deleteIcon).toHaveBeenCalledWith('icon-000'))

    // Search resets scroll offset and exits virtual mode below threshold.
    const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')
    expect(scroller).not.toBeNull()
    scroller!.scrollTop = 200

    const searchInput = screen.getByRole('searchbox')
    fireEvent.change(searchInput, { target: { value: 'Badge 123' } })
    expect(scroller!.scrollTop).toBe(0)
    expect(screen.queryByTestId('custom-icon-list-virtual')).not.toBeInTheDocument()
    expect(screen.getByText('Badge 123')).toBeInTheDocument()
  })

  it('does not steal focus when icons refresh after keyboard navigation', () => {
    iconsState.current = makeIcons(120)
    const { container, rerender } = renderGrid()

    const firstBtn = container.querySelector<HTMLButtonElement>(
      'button[data-custom-icon-id="icon-000"]'
    )!
    firstBtn.focus()
    fireEvent.keyDown(firstBtn, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      container.querySelector<HTMLButtonElement>('button[data-custom-icon-id="icon-001"]')
    )

    const urlInput = screen.getByLabelText('Image link')
    urlInput.focus()
    expect(document.activeElement).toBe(urlInput)

    // Simulate store refresh with a fresh icons array reference.
    iconsState.current = [...iconsState.current]
    rerender(
      <I18nextProvider i18n={i18n}>
        <CustomIconGrid onSelect={vi.fn()} />
      </I18nextProvider>
    )
    expect(document.activeElement).toBe(urlInput)
  })
})
