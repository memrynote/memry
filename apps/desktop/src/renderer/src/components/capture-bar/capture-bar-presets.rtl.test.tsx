/**
 * The presets menu opens a sub-panel with the arrow that points into it and
 * goes back with the opposite one. In RTL the rows' chevron points left and the
 * back button sits on the right, so the keys follow the visual direction.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { CapturePresets, type PresetsPanel } from './capture-bar-presets'
import type { MergedPresets, TaskPresets } from './capture-presets'

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { clockFormat: '24h' } })
}))

const presets: MergedPresets = {
  priority: 'none',
  projectId: null,
  statusId: null,
  dueDate: null,
  dueTime: null,
  startDate: null,
  repeat: null,
  reminderAt: null,
  tags: []
}

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

let dirSheet: HTMLStyleElement | null = null

afterEach(() => {
  document.documentElement.removeAttribute('dir')
  dirSheet?.remove()
  dirSheet = null
})

function setDirection(dir: 'ltr' | 'rtl'): void {
  document.documentElement.dir = dir
  // jsdom neither maps `dir` to `direction` nor inherits it, so state the
  // browser's cascade for the portaled popover content.
  dirSheet = document.createElement('style')
  dirSheet.textContent = `[dir='${dir}'], [dir='${dir}'] * { direction: ${dir}; }`
  document.head.append(dirSheet)
}

function renderPresets(panel: PresetsPanel): ReturnType<typeof vi.fn> {
  const onPanelChange = vi.fn()
  render(
    <I18nextProvider i18n={i18nEn}>
      <CapturePresets
        presets={presets satisfies TaskPresets}
        merged={presets}
        overriddenByText={{ priority: false, projectId: false, repeat: false }}
        projects={[]}
        defaultProjectId={null}
        showDateChip
        panel={panel}
        onPanelChange={onPanelChange}
        onChange={vi.fn()}
        onLinkNote={vi.fn()}
        onReturnFocus={vi.fn()}
      />
    </I18nextProvider>
  )
  return onPanelChange
}

async function focusRow(view: string): Promise<void> {
  // Let the view's own focus-on-open land first, so it cannot steal focus back.
  await waitFor(() => expect(document.activeElement).toHaveAttribute('data-preset-item'))
  const row = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-preset-view="${view}"]`)
    if (!el) throw new Error(`row ${view} not rendered`)
    return el
  })
  row.focus()
}

describe('CapturePresets arrow keys follow the visual direction', () => {
  it('LTR: ArrowRight opens the focused row, ArrowLeft does not', async () => {
    setDirection('ltr')
    const onPanelChange = renderPresets('root')
    await focusRow('repeat')

    await userEvent.keyboard('{ArrowLeft}')
    expect(onPanelChange).not.toHaveBeenCalled()

    await userEvent.keyboard('{ArrowRight}')
    expect(onPanelChange).toHaveBeenCalledWith('repeat')
  })

  it('RTL: ArrowLeft opens the focused row, ArrowRight does not', async () => {
    setDirection('rtl')
    const onPanelChange = renderPresets('root')
    await focusRow('repeat')

    await userEvent.keyboard('{ArrowRight}')
    expect(onPanelChange).not.toHaveBeenCalled()

    await userEvent.keyboard('{ArrowLeft}')
    expect(onPanelChange).toHaveBeenCalledWith('repeat')
  })

  it('LTR: ArrowLeft in a sub-panel goes back, ArrowRight does not', async () => {
    setDirection('ltr')
    const onPanelChange = renderPresets('repeat')
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-preset-item'))

    await userEvent.keyboard('{ArrowRight}')
    expect(onPanelChange).not.toHaveBeenCalled()

    await userEvent.keyboard('{ArrowLeft}')
    expect(onPanelChange).toHaveBeenCalledWith('root')
  })

  it('RTL: ArrowRight in a sub-panel goes back, ArrowLeft does not', async () => {
    setDirection('rtl')
    const onPanelChange = renderPresets('repeat')
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-preset-item'))

    await userEvent.keyboard('{ArrowLeft}')
    expect(onPanelChange).not.toHaveBeenCalled()

    await userEvent.keyboard('{ArrowRight}')
    expect(onPanelChange).toHaveBeenCalledWith('root')
  })
})
