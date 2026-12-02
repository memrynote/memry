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
})
