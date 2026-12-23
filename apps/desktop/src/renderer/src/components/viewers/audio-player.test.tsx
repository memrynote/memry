import { beforeAll, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { AudioPlayer } from './audio-player'

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

function renderPlayer(): void {
  render(
    <I18nextProvider i18n={i18nEn}>
      <AudioPlayer src="/vault/memo.m4a" fileName="memo.m4a" />
    </I18nextProvider>
  )
}

describe('AudioPlayer accessible names', () => {
  it('names the seek and volume sliders', () => {
    renderPlayer()

    expect(screen.getByRole('slider', { name: 'Seek' })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument()
  })

  it('names the mute button after the action it performs', async () => {
    const user = userEvent.setup()
    renderPlayer()

    await user.click(screen.getByRole('button', { name: 'Mute' }))

    expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mute' })).not.toBeInTheDocument()
  })
})
