import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import type { ReactElement } from 'react'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TagDeleteDialog } from './tag-delete-dialog'

describe('TagDeleteDialog', () => {
  let i18nEn: I18nInstance
  let i18nTr: I18nInstance

  beforeAll(async () => {
    i18nEn = await createRendererI18n({ locale: 'en' })
    i18nTr = await createRendererI18n({ locale: 'tr' })
  })

  it('keeps the dialog open and says the tag survived when the delete fails', async () => {
    const onOpenChange = vi.fn()
    const onConfirm = vi.fn().mockRejectedValue(new Error('tags_delete refused'))
    render(
      <I18nextProvider i18n={i18nEn}>
        <TagDeleteDialog tag="work" open onOpenChange={onOpenChange} onConfirm={onConfirm} />
      </I18nextProvider>
    )

    await userEvent.click(screen.getByRole('button', { name: 'Delete tag' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to delete tag')
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Delete tag' })).toBeEnabled()
  })

  it('closes without an error when the delete succeeds', async () => {
    const onOpenChange = vi.fn()
    render(
      <I18nextProvider i18n={i18nEn}>
        <TagDeleteDialog
          tag="work"
          open
          onOpenChange={onOpenChange}
          onConfirm={() => Promise.resolve()}
        />
      </I18nextProvider>
    )

    await userEvent.click(screen.getByRole('button', { name: 'Delete tag' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('labels the confirm button and the failure in the active locale', async () => {
    let settle: (value: unknown) => void = () => {}
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          settle = reject
        })
    )
    render(
      <I18nextProvider i18n={i18nTr}>
        <TagDeleteDialog tag="iş" open onOpenChange={() => {}} onConfirm={onConfirm} />
      </I18nextProvider>
    )

    expect(screen.queryByRole('button', { name: 'Delete tag' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Etiketi sil' }))
    expect(await screen.findByRole('button', { name: 'Siliniyor…' })).toBeDisabled()

    settle(new Error('tags_delete refused'))

    expect(await screen.findByRole('alert')).toHaveTextContent('Etiket silinemedi')
    expect(await screen.findByRole('button', { name: 'Etiketi sil' })).toBeEnabled()
  })

  it('clears the failure when the dialog is opened again', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('tags_delete refused'))
    const view = (open: boolean): ReactElement => (
      <I18nextProvider i18n={i18nEn}>
        <TagDeleteDialog tag="work" open={open} onOpenChange={() => {}} onConfirm={onConfirm} />
      </I18nextProvider>
    )
    const { rerender } = render(view(true))
    await userEvent.click(screen.getByRole('button', { name: 'Delete tag' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    rerender(view(false))
    rerender(view(true))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
