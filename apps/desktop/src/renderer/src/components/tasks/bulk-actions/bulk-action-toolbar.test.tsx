import { fireEvent, render, screen, within } from '@testing-library/react'
import type { i18n as I18nInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { createRendererI18n } from '@memry/i18n/renderer'
import { BulkActionToolbar } from './bulk-action-toolbar'

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div role="menu">{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onClick
  }: {
    children: React.ReactNode
    onClick?: () => void
  }) => (
    <button type="button" role="menuitem" onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  )
}))

const renderToolbar = (i18n: I18nInstance, onChangePriority = vi.fn()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <BulkActionToolbar
        selectedCount={2}
        onComplete={vi.fn()}
        onChangePriority={onChangePriority}
        onChangeDueDate={vi.fn()}
        onMoveToProject={vi.fn()}
        onArchive={vi.fn()}
        onDelete={vi.fn()}
        onCancel={vi.fn()}
        projects={[]}
      />
    </I18nextProvider>
  )

const menuLabels = (index: number): string[] =>
  within(screen.getAllByRole('menu')[index])
    .getAllByRole('menuitem')
    .map((item) => item.textContent ?? '')

describe('BulkActionToolbar option menus', () => {
  let i18n: I18nInstance

  beforeAll(async () => {
    i18n = await createRendererI18n({ locale: 'de' })
  })

  it('lists each priority once, labelled in the active locale', () => {
    const onChangePriority = vi.fn()
    renderToolbar(i18n, onChangePriority)

    const tasks = i18n.getFixedT('de', 'tasks')
    expect(menuLabels(0)).toEqual([
      tasks('task.priorityLabels.urgent'),
      tasks('task.priorityLabels.high'),
      tasks('task.priorityLabels.medium'),
      tasks('task.priorityLabels.low'),
      tasks('task.priorityLabels.none')
    ])
    expect(menuLabels(0)).toContain('Niedrig')

    for (const item of within(screen.getAllByRole('menu')[0]).getAllByRole('menuitem')) {
      fireEvent.click(item)
    }
    expect(onChangePriority.mock.calls.filter(([p]) => p === 'none')).toHaveLength(1)
  })

  it('labels the due date options in the active locale', () => {
    renderToolbar(i18n)

    const tasks = i18n.getFixedT('de', 'tasks')
    const calendar = i18n.getFixedT('de', 'calendar')
    expect(menuLabels(1)).toEqual([
      tasks('filters.dueDate.today'),
      tasks('filters.dueDate.tomorrow'),
      tasks('filters.dueDate.nextWeek'),
      tasks('phaseF.componentsTasksDatePickerCalendar.nextMonth'),
      tasks('phaseF.componentsTasksDueDatePicker.pickADate'),
      calendar('task-popover.remove-due-date')
    ])
    expect(menuLabels(1)).toContain('Heute')
  })
})
