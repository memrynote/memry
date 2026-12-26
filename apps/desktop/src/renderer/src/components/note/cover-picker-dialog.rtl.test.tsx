import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/notes-service', () => ({
  notesService: {
    listVaultAttachments: vi.fn().mockResolvedValue([]),
    insertExistingAttachment: vi.fn(),
    uploadAttachment: vi.fn(),
    downloadAttachmentFromUrl: vi.fn()
  }
}))

vi.mock('@/hooks/use-vault', () => ({
  useVault: () => ({ vaultPath: '/vault' })
}))

vi.mock('@/services/unsplash-service', () => ({
  unsplashService: {
    search: vi.fn().mockResolvedValue({ ok: true, photos: [], rateLimitRemaining: null }),
    download: vi.fn()
  }
}))

import { CoverPickerDialog } from './cover-picker-dialog'
import { noteCoverImageTarget } from './cover-image-target'

// The picker is portaled under <body>, so it takes its direction from <html dir>.
// jsdom neither maps `dir` to `direction` nor inherits `direction`, so this
// rule stands in for the browser's UA stylesheet plus inheritance.
const DIR_RULE = '[dir="rtl"], [dir="rtl"] * { direction: rtl }'

const dirStyle = document.createElement('style')
dirStyle.textContent = DIR_RULE

function renderPicker(dir: 'ltr' | 'rtl') {
  document.documentElement.setAttribute('dir', dir)
  document.head.appendChild(dirStyle)
  render(
    <CoverPickerDialog
      anchor={{ x: 0, y: 0 }}
      onOpenChange={vi.fn()}
      target={noteCoverImageTarget('nte_9f2c1a', 'Upload failed')}
      onApply={vi.fn()}
    />
  )
}

const selectedWash = () =>
  screen
    .getAllByTestId('cover-picker-wash')
    .findIndex((tile) => tile.getAttribute('aria-selected') === 'true')

afterEach(() => {
  document.documentElement.removeAttribute('dir')
  dirStyle.remove()
})

describe('CoverPickerDialog grid arrows', () => {
  it('moves forward on ArrowLeft and back on ArrowRight in RTL', async () => {
    const user = userEvent.setup()
    renderPicker('rtl')

    await user.keyboard('{ArrowLeft}')
    expect(selectedWash()).toBe(1)

    await user.keyboard('{ArrowRight}')
    expect(selectedWash()).toBe(0)
  })

  it('moves forward on ArrowRight in LTR', async () => {
    const user = userEvent.setup()
    renderPicker('ltr')

    await user.keyboard('{ArrowRight}')
    expect(selectedWash()).toBe(1)

    await user.keyboard('{ArrowLeft}')
    expect(selectedWash()).toBe(0)
  })

  it('keeps a row step on ArrowDown in RTL', async () => {
    const user = userEvent.setup()
    renderPicker('rtl')

    await user.keyboard('{ArrowDown}')
    expect(selectedWash()).toBe(4)
  })
})
