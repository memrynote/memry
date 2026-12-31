import { screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { renderWithProviders, userEvent } from '@tests/utils/render'
import { commands } from '../../../../generated/bindings'
import { tagLabelColor } from '@/components/note/tags-row/tag-colors'
import { CalendarTagPicker } from './calendar-tag-picker'

it('shows the note tag color in the event and the picker without changing the saved spelling', async () => {
  vi.mocked(commands.tagsGetAllWithCounts).mockResolvedValue([
    { name: 'Family', count: 1, color: '#17806A', icon: null, categoryId: null, sortOrder: 0 }
  ])
  const user = userEvent.setup()
  const change = vi.fn()
  renderWithProviders(<CalendarTagPicker values={['family']} onChange={change} />)

  const color = tagLabelColor('#17806A')
  await waitFor(() => expect(screen.getByTitle('family')).toHaveStyle({ color }))
  await user.click(screen.getByRole('button', { name: /^Tags/ }))
  const choices = screen.getAllByTitle('family')
  expect(choices).toHaveLength(2)
  expect(choices[1]).toHaveStyle({ color })
  await user.click(screen.getByRole('checkbox', { name: '#family' }))
  expect(change).toHaveBeenCalledWith([])
})
