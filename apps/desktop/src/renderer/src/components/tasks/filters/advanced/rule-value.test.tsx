import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { TaskFilterRule } from '@memry/domain-tasks/filtering'
import type { Project } from '@/data/tasks-data'
import { RuleValue, RULE_VALUE_VIRTUALIZE_THRESHOLD } from './rule-value'

function buildProjects(count: number, statusesPerProject = 3): Project[] {
  return Array.from({ length: count }, (_, pIdx) => ({
    id: `proj-${pIdx}`,
    name: `Project ${String(pIdx).padStart(3, '0')}`,
    description: '',
    color: '#3B82F6',
    icon: 'folder',
    statuses: Array.from({ length: statusesPerProject }, (_s, sIdx) => ({
      id: `status-${pIdx}-${sIdx}`,
      name: sIdx === statusesPerProject - 1 ? `UniqueDone-${pIdx}` : `Stage ${sIdx}`,
      color: '#10B981',
      type: sIdx === statusesPerProject - 1 ? ('done' as const) : ('todo' as const),
      order: sIdx
    })),
    isDefault: pIdx === 0,
    isArchived: false,
    createdAt: new Date(0),
    taskCount: 0
  }))
}

describe('RuleValue', () => {
  it('renders non-virtualized project picker below threshold and toggles selection', async () => {
    const user = userEvent.setup()
    const projects = buildProjects(5)
    const onChange = vi.fn()
    const rule: TaskFilterRule = {
      field: 'project',
      op: 'any',
      values: []
    }

    render(<RuleValue rule={rule} onChange={onChange} tasks={[]} projects={projects} />)

    await user.click(screen.getByRole('button'))
    expect(screen.queryByTestId('rule-value-virtual-list')).not.toBeInTheDocument()

    await user.click(screen.getByRole('option', { name: 'Project 002' }))
    expect(onChange).toHaveBeenCalledWith({ ...rule, values: ['proj-2'] })
  })

  it('virtualizes large project lists with RTL logical positioning, search narrowing, and keyboard nav past viewport', async () => {
    const user = userEvent.setup()
    const projects = buildProjects(120)
    const onChange = vi.fn()
    const rule: TaskFilterRule = {
      field: 'project',
      op: 'any',
      values: []
    }

    render(<RuleValue rule={rule} onChange={onChange} tasks={[]} projects={projects} />)

    await user.click(screen.getByRole('button'))

    const virtualList = screen.getByTestId('rule-value-virtual-list')
    const mountedRows = virtualList.querySelectorAll('[data-index]')
    expect(mountedRows.length).toBeGreaterThan(0)
    expect(mountedRows.length).toBeLessThan(RULE_VALUE_VIRTUALIZE_THRESHOLD)
    expect(mountedRows[0].className).toContain('start-0')
    expect(mountedRows[0].className).toContain('end-0')

    // Focus the first option, then jump past viewport with End to the 120th project.
    const firstOption = screen.getByRole('option', { name: 'Project 000' })
    firstOption.focus()
    fireEvent.keyDown(firstOption, { key: 'End' })

    const lastOption = screen.getByRole('option', { name: 'Project 119' })
    expect(document.activeElement).toBe(lastOption)

    await user.click(lastOption)
    expect(onChange).toHaveBeenCalledWith({ ...rule, values: ['proj-119'] })

    // Filter narrowing collapses below threshold cleanly.
    const searchInput = screen.getByRole('textbox')
    await user.type(searchInput, 'Project 077')
    expect(screen.queryByTestId('rule-value-virtual-list')).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Project 077' })).toBeInTheDocument()
  })

  it('virtualizes status lists with interleaved project section headings and navigates off-screen statuses', async () => {
    const user = userEvent.setup()
    // 40 projects * (1 section header + 4 statuses) = 200 virtual rows
    const projects = buildProjects(40, 4)
    const onChange = vi.fn()
    const rule: TaskFilterRule = {
      field: 'status',
      op: 'any',
      values: []
    }

    render(<RuleValue rule={rule} onChange={onChange} tasks={[]} projects={projects} />)

    await user.click(screen.getByRole('button'))

    const virtualList = screen.getByTestId('rule-value-virtual-list')
    const mountedOptions = virtualList.querySelectorAll('button[data-rule-option-key]')
    expect(mountedOptions.length).toBeGreaterThan(0)
    expect(mountedOptions.length).toBeLessThan(RULE_VALUE_VIRTUALIZE_THRESHOLD)

    // Jump to the final status across 40 interleaved project headings.
    const firstOption = mountedOptions[0] as HTMLButtonElement
    firstOption.focus()
    fireEvent.keyDown(firstOption, { key: 'End' })

    const lastStatus = screen.getByRole('option', { name: 'UniqueDone-39' })
    expect(document.activeElement).toBe(lastStatus)

    // Filter to a single status: keeps only that project's heading + matching status.
    const searchInput = screen.getByRole('textbox')
    await user.type(searchInput, 'UniqueDone-25')
    expect(screen.getByText('Project 025')).toBeInTheDocument()
    expect(screen.queryByText('Project 000')).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'UniqueDone-25' })).toBeInTheDocument()

    await user.click(screen.getByRole('option', { name: 'UniqueDone-25' }))
    expect(onChange).toHaveBeenCalledWith({ ...rule, values: ['status-25-3'] })
  })
})
