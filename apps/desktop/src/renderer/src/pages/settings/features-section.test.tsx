import { commands } from '../../../../generated/bindings'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { FeaturesSection } from './features-section'

beforeEach(() => {
  vi.mocked(commands.settingsGetGroup).mockResolvedValue({
    home: true,
    inbox: true,
    journal: true,
    tasks: true,
    calendar: true,
    graph: true
  })
})

describe('FeaturesSection', () => {
  it('persists a toggle to setFeaturesSettings', async () => {
    render(<FeaturesSection />)
    const tasksSwitch = await screen.findByRole('switch', { name: /tasks/i })
    fireEvent.click(tasksSwitch)
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('features', { tasks: false })
    )
  })
})
