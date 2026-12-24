import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { Switch } from '@/components/ui/switch'
import { SettingRow, SettingRowTall } from './settings-primitives'

describe('settings rows name their controls', () => {
  it('SettingRow groups an unlabelled control under the row label', () => {
    render(
      <>
        <SettingRow label="Review reminder" description="Nudge me to empty the inbox">
          <Switch />
        </SettingRow>
        <SettingRow label="Show preview">
          <Switch />
        </SettingRow>
      </>
    )

    const group = screen.getByRole('group', { name: 'Review reminder' })
    expect(within(group).getByRole('switch')).toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: 'Show preview' })).getByRole('switch')
    ).toBeInTheDocument()
  })

  it('SettingRowTall groups its content under the row label', () => {
    render(
      <SettingRowTall label="Journal path" description="Where entries are written">
        <input type="text" />
      </SettingRowTall>
    )

    const group = screen.getByRole('group', { name: 'Journal path' })
    expect(within(group).getByRole('textbox')).toBeInTheDocument()
  })

  it('SettingRowTall keeps the row gap between several children', () => {
    render(
      <SettingRowTall label="Journal path">
        <input type="text" />
        <p>Preview</p>
      </SettingRowTall>
    )

    const row = document.querySelector('[data-settings-label="Journal path"]')
    const group = screen.getByRole('group', { name: 'Journal path' })
    expect(row).toHaveClass('flex', 'flex-col', 'gap-2.5')
    expect(group).toHaveClass('flex', 'flex-col', 'gap-2.5')
    expect(within(group).getByText('Preview')).toBeInTheDocument()
  })
})
