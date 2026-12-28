import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { TEMPLATES_VIRTUALIZE_THRESHOLD, TemplatesSettings } from './templates-section'

const openTab = vi.fn()
const deleteTemplate = vi.fn()
const duplicateTemplate = vi.fn()
const toastSuccess = vi.fn()
const toastError = vi.fn()
const closeSettings = vi.fn()

let templatesState: Array<{
  id: string
  name: string
  description?: string
  icon?: string | null
  isBuiltIn: boolean
}> = []
let isLoadingState = false

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      if (key === 'templates.copySuffix') return `${String(values?.name)} Copy`
      if (key === 'properties.v2.actionsAria') return `Actions for ${String(values?.name)}`
      return key
    }
  })
}))

vi.mock('@/hooks/use-templates', () => ({
  useTemplates: () => ({
    templates: templatesState,
    isLoading: isLoadingState,
    deleteTemplate,
    duplicateTemplate
  })
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({ openTab }),
  useTabActions: () => ({ openTab })
}))

vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ close: closeSettings })
}))

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args)
  }
}))

vi.mock('@/components/settings/settings-primitives', () => ({
  SettingsHeader: ({
    title,
    subtitle,
    action
  }: {
    title: string
    subtitle: string
    action?: React.ReactNode
  }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {action}
    </header>
  ),
  SettingsGroupHeading: ({ label, action }: { label: string; action?: React.ReactNode }) => (
    <div>
      <h4>{label}</h4>
      {action}
    </div>
  ),
  SETTINGS_CARD: 'settings-card'
}))

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="alertdialog">{children}</div> : null,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
  AlertDialogAction: ({
    children,
    onClick
  }: {
    children: React.ReactNode
    onClick?: () => void
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  )
}))

async function openRowMenu(user: ReturnType<typeof userEvent.setup>, name = 'Meeting Notes') {
  await user.click(screen.getByRole('button', { name: `Actions for ${name}` }))
}

describe('TemplatesSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isLoadingState = false
    templatesState = [
      {
        id: 'built-in',
        name: 'Daily Journal',
        description: 'Default daily shape',
        icon: null,
        isBuiltIn: true
      },
      {
        id: 'custom',
        name: 'Meeting Notes',
        description: 'Agenda and decisions',
        icon: 'M',
        isBuiltIn: false
      }
    ]
    deleteTemplate.mockResolvedValue(true)
    duplicateTemplate.mockResolvedValue({ id: 'copy' })
  })

  it('renders loading and empty custom-template states', () => {
    isLoadingState = true
    const { rerender } = render(<TemplatesSettings />)
    expect(screen.getByText('templates.loading')).toBeInTheDocument()

    isLoadingState = false
    templatesState = []
    rerender(<TemplatesSettings />)
    expect(screen.getByText('templates.empty.title')).toBeInTheDocument()
    expect(screen.getByText('templates.empty.description')).toBeInTheDocument()
  })

  it('splits my templates and built-ins, with New template in the my-templates header', () => {
    render(<TemplatesSettings />)

    const mine = screen.getByRole('region', { name: 'templates.v2.groups.mine' })
    const builtIn = screen.getByRole('region', { name: 'templates.groups.builtIn' })

    expect(within(mine).getByRole('button', { name: /templates.v2.new/ })).toBeInTheDocument()
    expect(within(mine).getByRole('button', { name: 'Meeting Notes' })).toBeInTheDocument()
    expect(within(builtIn).getByRole('button', { name: 'Daily Journal' })).toBeInTheDocument()
    expect(within(builtIn).queryByRole('button', { name: /templates.v2.new/ })).toBeNull()
  })

  it.each(['custom:i4D0i_NKqVZr0a9eb-6B3', 'icon:StarIcon'])(
    'draws a %s template icon as an icon, not as literal text',
    (icon) => {
      templatesState = [{ id: 'custom', name: 'Meeting Notes', icon, isBuiltIn: false }]
      render(<TemplatesSettings />)

      expect(screen.getByRole('button', { name: 'Meeting Notes' }).textContent).not.toContain(icon)
    }
  )

  it('opens create and edit tabs', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)

    await user.click(screen.getByRole('button', { name: /templates.v2.new/ }))
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'template-editor',
        title: 'templates.newTemplateTitle',
        path: '/templates/new'
      })
    )

    await openRowMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /templates.actions.edit/ }))
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'template-editor',
        title: 'Meeting Notes',
        path: '/templates/custom',
        entityId: 'custom'
      })
    )
  })

  it('duplicates custom templates', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)

    await openRowMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /templates.actions.duplicate/ }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Meeting Notes Copy')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'templates.actions.duplicate' }).at(-1)!)

    await waitFor(() =>
      expect(duplicateTemplate).toHaveBeenCalledWith('custom', 'Meeting Notes Copy')
    )
    expect(toastSuccess).toHaveBeenCalledWith('templates.toasts.duplicated')
  })

  it('deletes custom templates and reports mutation failures', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<TemplatesSettings />)

    await openRowMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /templates.actions.delete/ }))
    await user.click(screen.getByRole('button', { name: 'button.delete' }))
    await waitFor(() => expect(deleteTemplate).toHaveBeenCalledWith('custom'))
    expect(toastSuccess).toHaveBeenCalledWith('templates.toasts.deleted')

    deleteTemplate.mockResolvedValue(false)
    duplicateTemplate.mockResolvedValue(null)
    rerender(<TemplatesSettings />)

    await openRowMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /templates.actions.delete/ }))
    await user.click(screen.getByRole('button', { name: 'button.delete' }))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('templates.toasts.deleteFailed'))

    await openRowMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /templates.actions.duplicate/ }))
    await user.clear(screen.getByDisplayValue('Meeting Notes Copy'))
    await user.click(screen.getAllByRole('button', { name: 'templates.actions.duplicate' }).at(-1)!)
    expect(duplicateTemplate).not.toHaveBeenCalled()

    await user.type(screen.getByRole('textbox'), 'Copy')
    await user.click(screen.getAllByRole('button', { name: 'templates.actions.duplicate' }).at(-1)!)
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('templates.toasts.duplicateFailed'))
  })

  it('names the custom-row actions trigger, which opens Edit, Duplicate and Delete', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)

    expect(screen.queryByRole('button', { name: 'Actions for Daily Journal' })).toBeNull()
    await openRowMenu(user)

    const menu = await screen.findByRole('menu')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['templates.actions.edit', 'templates.actions.duplicate', 'templates.actions.delete'])
    expect(openTab).not.toHaveBeenCalled()
  })

  it('closes settings modal when creating a template', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)
    await user.click(screen.getByRole('button', { name: /templates.v2.new/ }))
    expect(closeSettings).toHaveBeenCalledTimes(1)
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'template-editor', path: '/templates/new' })
    )
  })

  it('closes settings modal when editing a template', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)
    await openRowMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /templates.actions.edit/ }))
    expect(closeSettings).toHaveBeenCalledTimes(1)
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'template-editor', path: '/templates/custom' })
    )
  })
})

describe('TemplatesSettings — row click', () => {
  it('opens the editor tab when a row is clicked', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)

    await user.click(await screen.findByRole('button', { name: 'Meeting Notes' }))

    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'template-editor', entityId: 'custom' })
    )
    expect(closeSettings).toHaveBeenCalled()
  })

  it('opens built-in templates in the same tab type', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)

    await user.click(await screen.findByRole('button', { name: 'Daily Journal' }))

    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'template-editor', entityId: 'built-in' })
    )
  })

  it('clicking a dropdown menu item does not also open the row tab', async () => {
    const user = userEvent.setup()
    render(<TemplatesSettings />)
    // DropdownMenuContent's stopPropagation keeps the menu-item click from reaching
    // the row's onSelect; Duplicate must not open a tab.
    await openRowMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /templates.actions.duplicate/ }))
    expect(openTab).not.toHaveBeenCalled()
  })
})

describe('TemplatesSettings — virtualization and hoisted single menu safety', () => {
  const makeTemplates = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `custom-${i}`,
      name: `Template ${String(i).padStart(3, '0')}`,
      description: `Description ${i}`,
      icon: null,
      isBuiltIn: false
    }))

  beforeEach(() => {
    vi.clearAllMocks()
    isLoadingState = false
    deleteTemplate.mockResolvedValue(true)
    duplicateTemplate.mockResolvedValue({ id: 'copy' })
  })

  it('keeps small lists inline and virtualizes lists at or above the threshold', async () => {
    const user = userEvent.setup()
    templatesState = makeTemplates(TEMPLATES_VIRTUALIZE_THRESHOLD - 1)
    const { rerender } = render(<TemplatesSettings />)

    expect(screen.queryByTestId('templates-virtual-scroll')).toBeNull()
    expect(
      screen.getByRole('button', {
        name: `Template ${String(TEMPLATES_VIRTUALIZE_THRESHOLD - 2).padStart(3, '0')}`
      })
    ).toBeInTheDocument()

    templatesState = makeTemplates(80)
    rerender(<TemplatesSettings />)

    const scrollBox = screen.getByTestId('templates-virtual-scroll')
    const renderedItems = scrollBox.querySelectorAll('[role="listitem"]')
    expect(renderedItems.length).toBeGreaterThan(0)
    expect(renderedItems.length).toBeLessThan(80)
    expect(renderedItems[0].getAttribute('aria-setsize')).toBe('80')
    expect(renderedItems[0].getAttribute('aria-posinset')).toBe('1')

    // Opening the single lazy menu on a virtualized row works and restores focus on Escape.
    const trigger = screen.getByRole('button', { name: 'Actions for Template 000' })
    await user.click(trigger)
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Actions for Template 000' })
    )
  })

  it('clears open menu state and releases body pointer-events when target template is deleted while menu is open', async () => {
    const user = userEvent.setup()
    const initial = makeTemplates(40)
    templatesState = initial
    const { rerender } = render(<TemplatesSettings />)

    await user.click(screen.getByRole('button', { name: 'Actions for Template 000' }))
    expect(await screen.findByRole('menu')).toBeInTheDocument()

    // Simulate external deletion of the open row's template while its menu is open.
    templatesState = initial.slice(1)
    rerender(<TemplatesSettings />)

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.body.style.pointerEvents).not.toBe('none')

    // Re-adding a template with the same ID must not spontaneously reopen the menu.
    templatesState = initial
    rerender(<TemplatesSettings />)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('activates the closed actions button and open menu items via keyboard without selecting the row', async () => {
    const user = userEvent.setup()
    templatesState = [
      {
        id: 'custom',
        name: 'Meeting Notes',
        description: 'Agenda and decisions',
        icon: null,
        isBuiltIn: false
      }
    ]
    render(<TemplatesSettings />)

    const actionsBtn = screen.getByRole('button', { name: 'Actions for Meeting Notes' })
    actionsBtn.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(openTab).not.toHaveBeenCalled()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    const actionsBtnAgain = screen.getByRole('button', { name: 'Actions for Meeting Notes' })
    actionsBtnAgain.focus()
    await user.keyboard(' ')
    const menu = await screen.findByRole('menu')
    expect(openTab).not.toHaveBeenCalled()

    const duplicateItem = within(menu).getByRole('menuitem', {
      name: /templates.actions.duplicate/
    })
    duplicateItem.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(openTab).not.toHaveBeenCalled()
  })
})
