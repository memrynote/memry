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
})
