/**
 * Accessible names and tooltips that used to be English template literals now
 * come from i18n keys: English output stays byte-identical (e2e selectors
 * match on it) and other locales get their own wording.
 */
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'

import { Cloud } from '@/lib/icons'
import type { Project } from '@/data/tasks-data'
import type { RepeatConfig, Task } from '@/data/task-model'
import type { Tab } from '@/contexts/tabs/types'
import { RepeatIndicator } from '@/components/tasks/repeat-indicator'
import { SectionDivider } from '@/components/tasks/section-divider'
import { QuickOptionsBar } from '@/components/tasks/quick-add/quick-options-bar'
import { TaskRow } from '@/components/tasks/task-row'
import { IconPicker } from '@/components/icon-picker'
import { AccessibleTab } from '@/components/tabs/accessible-tab'
import { SyncStatus } from '@/components/sync/sync-status'

vi.mock('@/hooks/use-reminders', () => ({
  useNextTaskReminders: () => new Map<string, string>()
}))
vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { clockFormat: '24h' } })
}))
vi.mock('@/components/tasks/inline-status-popover', () => ({
  InlineStatusPopover: () => <span />
}))
vi.mock('@/components/tasks/inline-priority-popover', () => ({
  InlinePriorityPopover: () => <span />
}))
vi.mock('@/components/tasks/interactive-project-badge', () => ({
  InteractiveProjectBadge: () => <span />
}))
vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ setActiveTab: vi.fn(), closeTab: vi.fn() }),
  useTabActions: () => ({ setActiveTab: vi.fn(), closeTab: vi.fn() })
}))
vi.mock('@/lib/render-note-icon', () => ({
  NoteIconDisplay: ({ value }: { value: string }) => <span>{value}</span>
}))
vi.mock('@/services/sync-account-service', () => ({
  syncAccountService: { repairDeviceKeys: vi.fn() }
}))
vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({
    state: { status: 'authenticated', encryptionState: 'ready' },
    resetAuthState: vi.fn(),
    openEncryptionPrompt: vi.fn()
  })
}))
vi.mock('@/contexts/sync-context', () => ({
  useSyncOptional: () => ({
    vaultBinding: { status: 'bound' },
    resolveVaultBinding: vi.fn(),
    openVaultBindingPrompt: vi.fn()
  })
}))
vi.mock('@/hooks/use-sync-status', () => ({
  useSyncStatus: () => ({
    status: 'idle',
    label: 'Synced',
    lastSyncLabel: 'now',
    dotColor: 'bg-green-500',
    IconComponent: Cloud,
    isAnimating: false,
    hasIssues: false,
    pendingCount: 0,
    localOnlyCount: 0,
    error: null,
    sessionExpired: false,
    clockSkewDetected: false,
    initialSyncProgress: null,
    syncActivity: { pushCount: 0, pullCount: 0 },
    triggerSync: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    clearError: vi.fn(),
    deviceKeysMissing: false
  })
}))

const project = {
  id: 'project-1',
  name: 'Inbox',
  color: '#ff671a',
  statuses: [{ id: 'todo', name: 'Todo', type: 'todo', color: '#aaa', order: 0 }]
} as unknown as Project

const task: Task = {
  id: 'task-1',
  title: 'Buy milk',
  description: '',
  projectId: 'project-1',
  statusId: 'todo',
  priority: 'none',
  dueDate: null,
  dueTime: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  linkedNoteIds: [],
  sourceNoteId: null,
  tags: [],
  parentId: null,
  subtaskIds: [],
  createdAt: new Date('2026-08-01T00:00:00Z'),
  completedAt: null,
  archivedAt: null
}

const tab = {
  id: 'tab-1',
  type: 'note',
  title: 'Daily Note',
  icon: 'file',
  path: '/notes/daily',
  isPinned: false,
  isModified: false,
  isPreview: false,
  isDeleted: false,
  lastAccessedAt: 1
} as Tab

function renderAll(i18n: I18nInstance, completed: boolean): void {
  render(
    <I18nextProvider i18n={i18n}>
      <RepeatIndicator
        config={{ frequency: 'daily', interval: 1 } as RepeatConfig}
        showTooltip={false}
      />
      <SectionDivider label="Overdue" count={2} onAddTask={vi.fn()} />
      <QuickOptionsBar onInsert={vi.fn()} />
      <TaskRow
        task={task}
        project={project}
        projects={[project]}
        isCompleted={completed}
        onClick={vi.fn()}
        onToggleSelect={vi.fn()}
        isSelectionMode
      />
      <IconPicker isOpen onClose={vi.fn()} onSelect={vi.fn()} />
      <AccessibleTab tab={tab} groupId="group-1" index={0} totalTabs={1} isActive />
      <SyncStatus onOpenSettings={vi.fn()} iconOnly />
    </I18nextProvider>
  )
}

describe('hardcoded accessible names go through i18n', () => {
  let en: I18nInstance
  let tr: I18nInstance

  beforeAll(async () => {
    en = await createRendererI18n({ locale: 'en' })
    tr = await createRendererI18n({ locale: 'tr' })
  })

  it('keeps the English names unchanged', () => {
    renderAll(en, true)

    expect(screen.getByLabelText(/^Repeating: /)).toBeInTheDocument()
    expect(screen.getByTitle('Add task to Overdue')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Insert !today: Due today' })).toHaveAttribute(
      'title',
      'Due today'
    )
    expect(screen.getByRole('button', { name: 'Task: Buy milk, completed' })).toBeInTheDocument()
    expect(screen.getByLabelText('Select Buy milk')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Select \w+ icon$/ }).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Close Daily Note tab' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sync status: Synced' })).toBeInTheDocument()
  })

  it('translates every name in Turkish', () => {
    renderAll(tr, false)

    expect(screen.getByLabelText(/^Tekrarlanan: /)).toBeInTheDocument()
    expect(screen.getByTitle('Overdue bölümüne görev ekle')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '!today ekle: Bugün teslim' })).toHaveAttribute(
      'title',
      'Bugün teslim'
    )
    expect(screen.getByRole('button', { name: 'Görev: Buy milk' })).toBeInTheDocument()
    expect(screen.getByLabelText('Buy milk görevini seç')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^\w+ simgesini seç$/ }).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Daily Note sekmesini kapat' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Eşitleme durumu: Synced' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^(Insert|Close|Sync status|Task:)/ })).toBeNull()
  })
})
