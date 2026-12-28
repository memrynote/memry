import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { TemplateListItem } from '@/services/templates-service'
import { TemplateSelector, TEMPLATE_SELECTOR_VIRTUALIZE_THRESHOLD } from './template-selector'

const mocks = vi.hoisted(() => ({
  templates: [
    { id: 'blank', name: 'Blank Note', description: '', icon: '📄', isBuiltIn: true }
  ] as TemplateListItem[],
  isLoading: false,
  useTemplatesSpy: vi.fn()
}))

vi.mock('@/hooks/use-templates', () => ({
  useTemplates: (options?: { autoLoad?: boolean }) => {
    mocks.useTemplatesSpy(options)
    return {
      templates: mocks.templates,
      isLoading: mocks.isLoading
    }
  }
}))

function buildCustomTemplates(count: number): TemplateListItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `custom-${i}`,
    name: `Template ${String(i).padStart(3, '0')}`,
    description: `Description for template ${i}`,
    icon: null,
    isBuiltIn: false
  }))
}

describe('TemplateSelector', () => {
  beforeEach(() => {
    mocks.useTemplatesSpy.mockClear()
    mocks.isLoading = false
    mocks.templates = [
      { id: 'blank', name: 'Blank Note', description: '', icon: '📄', isBuiltIn: true }
    ]
  })

  it('shows the Apply label and hides the folder-default checkbox in applyMode', () => {
    render(
      <TemplateSelector
        isOpen
        applyMode
        folderPath="projects"
        onSetFolderDefault={vi.fn()}
        onClose={vi.fn()}
        onSelect={vi.fn()}
      />
    )
    expect(screen.getByText('Apply Template')).toBeInTheDocument()
    expect(screen.queryByText('Set as folder default')).not.toBeInTheDocument()
  })

  it('passes autoLoad: false while closed and autoLoad: true when opened', () => {
    const { rerender } = render(
      <TemplateSelector isOpen={false} onClose={vi.fn()} onSelect={vi.fn()} />
    )
    expect(mocks.useTemplatesSpy).toHaveBeenLastCalledWith({ autoLoad: false })

    rerender(<TemplateSelector isOpen onClose={vi.fn()} onSelect={vi.fn()} />)
    expect(mocks.useTemplatesSpy).toHaveBeenLastCalledWith({ autoLoad: true })
  })

  it('virtualizes large custom template lists with RTL logical positioning and keeps DOM bounded', () => {
    mocks.templates = [
      ...buildCustomTemplates(200),
      { id: 'blank', name: 'Blank Note', description: '', icon: null, isBuiltIn: true }
    ]

    render(<TemplateSelector isOpen onClose={vi.fn()} onSelect={vi.fn()} />)

    const virtualContainer = screen.getByTestId('template-selector-virtual')
    const mountedRows = virtualContainer.querySelectorAll('[data-index]')
    expect(mountedRows.length).toBeGreaterThan(0)
    expect(mountedRows.length).toBeLessThan(TEMPLATE_SELECTOR_VIRTUALIZE_THRESHOLD)
    expect(mountedRows[0].className).toContain('start-0')
    expect(mountedRows[0].className).toContain('end-0')
  })

  it('supports search narrowing and keyboard navigation past the viewport', () => {
    mocks.templates = buildCustomTemplates(120)
    const onSelect = vi.fn()

    render(<TemplateSelector isOpen onClose={vi.fn()} onSelect={onSelect} />)

    const searchInput = screen.getByRole('textbox')
    // ArrowUp wraps to the final off-screen template (#119); Enter submits it.
    fireEvent.keyDown(searchInput, { key: 'ArrowUp' })
    expect(screen.getByText('Template 119')).toBeInTheDocument()
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('custom-119')

    // Filtering below threshold exits virtualization cleanly and matches exact item.
    onSelect.mockClear()
    fireEvent.change(searchInput, { target: { value: 'Template 042' } })
    expect(screen.queryByTestId('template-selector-virtual')).not.toBeInTheDocument()
    expect(screen.getByText('Template 042')).toBeInTheDocument()

    fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('custom-42')
  })

  it('keeps Essentials expanded across search hide/clear cycles and preserves ArrowDown parity', () => {
    mocks.templates = [
      { id: 'custom-1', name: 'Project Spec', description: '', icon: null, isBuiltIn: false },
      { id: 'builtin-1', name: 'Daily Standup', description: '', icon: null, isBuiltIn: true }
    ]
    const onSelect = vi.fn()

    render(<TemplateSelector isOpen onClose={vi.fn()} onSelect={onSelect} />)

    // Expand Essentials section
    fireEvent.click(screen.getByRole('button', { name: /essentials/i }))
    expect(screen.getByText('Daily Standup')).toBeInTheDocument()

    // Filter out built-ins so Essentials unmounts, then clear search
    const searchInput = screen.getByRole('textbox')
    fireEvent.change(searchInput, { target: { value: 'Project Spec' } })
    expect(screen.queryByText('Daily Standup')).not.toBeInTheDocument()

    fireEvent.change(searchInput, { target: { value: '' } })
    // Essentials must remain expanded in sync with builtInCollapsed state
    expect(screen.getByText('Daily Standup')).toBeInTheDocument()

    // ArrowDown twice moves from custom-1 -> builtin-1, Enter submits builtin-1
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('builtin-1')
  })

  it('scrolls expanded non-virtualized built-ins on cross-section keyboard nav from 100 virtualized custom templates', () => {
    mocks.templates = [
      ...buildCustomTemplates(100),
      { id: 'builtin-a', name: 'Meeting Brief', description: '', icon: null, isBuiltIn: true },
      { id: 'builtin-b', name: 'Retro Notes', description: '', icon: null, isBuiltIn: true }
    ]
    const scrollIntoViewSpy = vi.fn()
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy

    try {
      const onSelect = vi.fn()
      render(<TemplateSelector isOpen onClose={vi.fn()} onSelect={onSelect} />)

      fireEvent.click(screen.getByRole('button', { name: /essentials/i }))
      expect(screen.getByText('Retro Notes')).toBeInTheDocument()

      const searchInput = screen.getByRole('textbox')
      // ArrowUp wraps to the last expanded built-in row (non-virtualized) and scrolls it into view
      fireEvent.keyDown(searchInput, { key: 'ArrowUp' })
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest' })

      // ArrowDown wraps back to custom-0 across sections
      fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
      fireEvent.keyDown(searchInput, { key: 'Enter' })
      expect(onSelect).toHaveBeenCalledWith('custom-0')
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView
    }
  })

  it('ignores modified arrow keys and never submits hidden blank on empty search Enter', () => {
    mocks.templates = [
      { id: 'custom-1', name: 'Alpha Spec', description: '', icon: null, isBuiltIn: false },
      { id: 'custom-2', name: 'Beta Spec', description: '', icon: null, isBuiltIn: false }
    ]
    const onSelect = vi.fn()

    render(<TemplateSelector isOpen onClose={vi.fn()} onSelect={onSelect} />)

    const searchInput = screen.getByRole('textbox')
    // Cmd+ArrowDown should not be intercepted as list nav
    const metaEvent = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      metaKey: true,
      bubbles: true,
      cancelable: true
    })
    searchInput.dispatchEvent(metaEvent)
    expect(metaEvent.defaultPrevented).toBe(false)

    // Empty search results: pressing Enter must NOT submit hidden 'blank'
    fireEvent.change(searchInput, { target: { value: 'does-not-exist' } })
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(onSelect).not.toHaveBeenCalled()

    // Non-empty match where initial 'blank' is hidden: Enter submits visible match
    fireEvent.change(searchInput, { target: { value: 'Beta' } })
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('custom-2')
  })
})
