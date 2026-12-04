/**
 * Saving the edit modal closes it before the write lands, so a refused update
 * must surface as a toast and the page re-reads the stored project. Electron
 * swallowed the rejection (apps/desktop/src/renderer/src/pages/project/index.tsx:467).
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { tasksService } from '@/services/tasks-service'
import type { Project } from '@/data/tasks-data'
import { ProjectPage } from './index'

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  updateProject: vi.fn<(id: string, updates: unknown) => Promise<void>>()
}))

const project: Project = {
  id: 'p1',
  name: 'Hub',
  description: '',
  icon: 'folder',
  color: '#6366f1',
  statuses: [
    { id: 'todo', name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
    { id: 'done', name: 'Done', color: '#10b981', type: 'done', order: 1 }
  ],
  isDefault: false,
  isArchived: false,
  createdAt: new Date('2026-03-02T00:00:00.000Z'),
  taskCount: 0
}

vi.mock('sonner', () => ({ toast: { error: mocks.toastError, success: vi.fn() } }))

vi.mock('@/contexts/tasks', () => ({
  useTasksContext: () => ({
    tasks: [],
    projects: [project],
    addTask: vi.fn(),
    updateTask: vi.fn(),
    deleteTask: vi.fn(),
    updateProject: mocks.updateProject
  })
}))

vi.mock('@/contexts/tabs', () => ({ useTabActions: () => ({ openTab: vi.fn() }) }))
vi.mock('@/hooks', () => ({
  useUndoTracker: () => ({ registerUndo: vi.fn(), removeUndoEntry: vi.fn() })
}))
vi.mock('@/hooks/use-undoable-task-actions', () => ({ useUndoableTaskActions: () => ({}) }))
vi.mock('@/hooks/use-tab-view-state', () => ({
  useTabViewState: ({ defaultValue }: { defaultValue: unknown }) => [defaultValue, vi.fn()]
}))
vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))
vi.mock('./use-project-commands', () => ({ useProjectCommands: vi.fn() }))

// The hub's real loader runs; only the IPC behind it is faked.
vi.mock('@/services/tasks-service', () => ({
  tasksService: { listProjectContents: vi.fn(), getProject: vi.fn() },
  onProjectUpdated: vi.fn(() => () => {})
}))

// Children with their own suites; this file covers the page's save handler.
vi.mock('./project-capture-input', () => ({ ProjectCaptureInput: () => null }))
vi.mock('./project-rail', () => ({ ProjectRail: () => null }))
vi.mock('./tabs/overview-tab', () => ({ OverviewTab: () => null }))
vi.mock('./tabs/all-tab', () => ({ AllTab: () => null }))
vi.mock('./tabs/list-tab', () => ({ ListTab: () => null }))
vi.mock('@/components/tasks/task-list', () => ({ TaskList: () => null }))
vi.mock('@/components/tab-scroll-pane', () => ({ TabScrollPane: () => null }))
vi.mock('@/components/tasks/project-modal', () => ({
  ProjectModal: ({
    isOpen,
    onSave,
    project: edited
  }: {
    isOpen: boolean
    onSave: (project: Project) => void
    project: Project
  }) =>
    isOpen ? (
      <button type="button" onClick={() => onSave({ ...edited, name: 'Renamed' })}>
        save-project
      </button>
    ) : null
}))

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

beforeEach(() => {
  mocks.toastError.mockReset()
  mocks.updateProject.mockReset()
  vi.mocked(tasksService.listProjectContents).mockResolvedValue({
    notes: [],
    files: [],
    events: [],
    counts: { notes: 0, files: 0, events: 0 }
  })
  vi.mocked(tasksService.getProject).mockResolvedValue(null)
})

async function saveFromEditModal(): Promise<void> {
  const user = userEvent.setup()
  render(
    <I18nextProvider i18n={i18nEn}>
      <ProjectPage projectId="p1" />
    </I18nextProvider>
  )
  await waitFor(() => expect(tasksService.getProject).toHaveBeenCalledTimes(1))

  await user.click(screen.getByRole('button', { name: 'Project actions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Edit project' }))
  await user.click(screen.getByRole('button', { name: 'save-project' }))
}

describe('ProjectPage edit save', () => {
  it('toasts and re-reads the project when the update is refused', async () => {
    mocks.updateProject.mockRejectedValue(new Error('db closed'))

    await saveFromEditModal()

    expect(mocks.updateProject).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ name: 'Renamed' })
    )
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Failed to save project'))
    await waitFor(() => expect(tasksService.getProject).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'save-project' })).toBeNull()
  })

  it('stays quiet when the update lands', async () => {
    mocks.updateProject.mockResolvedValue(undefined)

    await saveFromEditModal()

    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledTimes(1))
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(tasksService.getProject).toHaveBeenCalledTimes(1)
  })
})
