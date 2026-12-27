import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Picker } from '@/components/ui/picker'
import type { SystemFontsState } from '@/hooks/use-system-fonts'
import { fontChoiceKey, type FontChoice } from '@/lib/interface-font'
import {
  FONT_FAMILY_VIRTUALIZE_THRESHOLD,
  FontFamilyPicker,
  FontFamilyPickerList
} from './font-family-picker'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => key
  })
}))

function makeFonts(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `Font Family ${String(i).padStart(3, '0')}`)
}

function renderOpenFontPicker({
  choice = { kind: 'builtin', family: 'system' },
  systemFonts,
  onSelect = vi.fn()
}: {
  choice?: FontChoice
  systemFonts: SystemFontsState
  onSelect?: (key: string) => void
}) {
  return {
    onSelect,
    ...render(
      <Picker defaultOpen value={fontChoiceKey(choice)} onValueChange={onSelect}>
        <Picker.Trigger>trigger</Picker.Trigger>
        <Picker.Content width={264} data-testid="font-picker-content">
          <Picker.Search placeholder="Search fonts..." />
          <FontFamilyPickerList choice={choice} systemFonts={systemFonts} />
        </Picker.Content>
      </Picker>
    )
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  document.documentElement.removeAttribute('style')
})

describe('FontFamilyPickerList virtualization and accessibility', () => {
  it('renders inline at or below the threshold and virtualizes 450 OS fonts with ARIA semantics', () => {
    // 7 built-in + 20 system = 27 <= 40 -> inline
    const { rerender } = render(
      <Picker defaultOpen value="builtin:system" onValueChange={vi.fn()}>
        <Picker.Trigger>trigger</Picker.Trigger>
        <Picker.Content width={264}>
          <Picker.Search placeholder="Search fonts..." />
          <FontFamilyPickerList
            choice={{ kind: 'builtin', family: 'system' }}
            systemFonts={{ status: 'ready', families: makeFonts(20) }}
          />
        </Picker.Content>
      </Picker>
    )

    expect(screen.queryByTestId('font-family-picker-virtual')).toBeNull()
    expect(screen.getAllByRole('option')).toHaveLength(27)
    expect(
      screen.getByText('appearance.typography.fontFamily.sections.builtin')
    ).toBeInTheDocument()
    expect(screen.getByText('appearance.typography.fontFamily.sections.system')).toBeInTheDocument()

    // 7 built-in + 450 system = 457 > 40 -> virtualized
    rerender(
      <Picker defaultOpen value="builtin:system" onValueChange={vi.fn()}>
        <Picker.Trigger>trigger</Picker.Trigger>
        <Picker.Content width={264}>
          <Picker.Search placeholder="Search fonts..." />
          <FontFamilyPickerList
            choice={{ kind: 'builtin', family: 'system' }}
            systemFonts={{ status: 'ready', families: makeFonts(450) }}
          />
        </Picker.Content>
      </Picker>
    )

    expect(screen.getByTestId('font-family-picker-virtual')).toBeInTheDocument()
    const options = screen.getAllByRole('option')
    expect(options.length).toBeGreaterThan(0)
    expect(options.length).toBeLessThan(25)
    expect(options[0]).toHaveAttribute('aria-setsize', '457')
    expect(options[0]).toHaveAttribute('aria-posinset', '1')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getByText('appearance.typography.fontFamily.sections.builtin')
    ).toBeInTheDocument()
  })

  it('filters from 450 fonts down to inline results, resets scrollTop, handles empty, and widens back', async () => {
    const user = userEvent.setup()
    renderOpenFontPicker({
      systemFonts: { status: 'ready', families: makeFonts(450) }
    })

    expect(screen.getByTestId('font-family-picker-virtual')).toBeInTheDocument()
    const listbox = screen.getByRole('listbox')
    act(() => {
      listbox.scrollTop = 4200
      fireEvent.scroll(listbox)
    })

    const search = screen.getByPlaceholderText('Search fonts...')
    await user.type(search, 'Family 44')

    // 10 matches ("Font Family 440" .. "Font Family 449") <= 40 -> inline, scrollTop reset to 0.
    // Built-in section has 0 matches, so no dangling separator is rendered.
    expect(screen.queryByTestId('font-family-picker-virtual')).toBeNull()
    expect(screen.getAllByRole('option')).toHaveLength(10)
    expect(document.querySelector('[data-slot="picker-separator"]')).toBeNull()
    expect(listbox.scrollTop).toBe(0)

    // Scroll inline results before clearing -> widening back must start at offset 0 (row 0 at 0px).
    listbox.scrollTop = 140
    await user.clear(search)
    const virtualContainer = screen.getByTestId('font-family-picker-virtual')
    expect(screen.getByRole('listbox').scrollTop).toBe(0)
    const row0 = virtualContainer.querySelector<HTMLElement>('[data-index="0"]')
    expect(row0).not.toBeNull()
    expect(row0?.style.transform).toBe('translateY(0px)')

    // No match -> empty state.
    await user.type(search, 'zzz')
    expect(screen.getByText('appearance.typography.fontFamily.empty')).toBeInTheDocument()
  })

  it('supports full-list ArrowDown/ArrowUp/Home/End/Enter navigation while keeping arrows in search input', async () => {
    const onSelect = vi.fn()
    renderOpenFontPicker({
      systemFonts: { status: 'ready', families: makeFonts(450) },
      onSelect
    })

    const content = screen.getByTestId('font-picker-content')
    const search = screen.getByPlaceholderText('Search fonts...')

    // Arrows belong to the caret while search input has focus.
    search.focus()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(search)

    // From content, ArrowDown lands on first option, ArrowUp wraps to the 450th system font.
    content.focus()
    fireEvent.keyDown(content, { key: 'ArrowDown' })
    expect(document.activeElement).toHaveAttribute('data-font-key', 'builtin:system')

    fireEvent.keyDown(content, { key: 'ArrowUp' })
    expect(document.activeElement).toHaveAttribute('data-font-key', 'system:Font Family 449')
    expect(document.activeElement).toHaveAttribute('aria-posinset', '457')
    expect(document.activeElement).toHaveAttribute('aria-setsize', '457')

    // Home jumps to first option, End jumps to last, Enter activates selection.
    fireEvent.keyDown(content, { key: 'Home' })
    expect(document.activeElement).toHaveAttribute('data-font-key', 'builtin:system')

    fireEvent.keyDown(content, { key: 'End' })
    expect(document.activeElement).toHaveAttribute('data-font-key', 'system:Font Family 449')

    await userEvent.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledWith('system:Font Family 449')
  })

  it('pins and highlights a currently selected system font deep in a 450-font list', () => {
    renderOpenFontPicker({
      choice: { kind: 'system', family: 'Font Family 380' },
      systemFonts: { status: 'ready', families: makeFonts(450) }
    })

    const selected = screen.getByRole('option', { name: 'Font Family 380' })
    expect(selected).toHaveAttribute('aria-selected', 'true')
    expect(selected).toHaveAttribute('aria-posinset', String(7 + 380 + 1))
    expect(selected).toHaveAttribute('aria-setsize', '457')
  })

  it('scales and dynamically measures rows at 24px root font size (including uninstalled description row)', () => {
    const prevFontSize = document.documentElement.style.fontSize
    document.documentElement.style.fontSize = '24px'

    const prevFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { check: () => false }
    })

    const offsetHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.index === undefined) return 0
        if (this.textContent?.includes('notInstalled')) return 66
        if (this.querySelector('[data-slot="picker-separator"]')) return 9
        return 42
      }
    })

    try {
      renderOpenFontPicker({
        choice: { kind: 'system', family: 'Missing Custom Font' },
        systemFonts: { status: 'ready', families: makeFonts(120) }
      })

      const container = screen.getByTestId('font-family-picker-virtual')
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-index]')).toSorted(
        (a, b) => Number(a.dataset.index) - Number(b.dataset.index)
      )

      // Verify consecutive mounted rows have strictly increasing non-overlapping translateY offsets.
      for (let i = 1; i < rows.length; i++) {
        const prevIdx = Number(rows[i - 1].dataset.index)
        const currIdx = Number(rows[i].dataset.index)
        if (currIdx !== prevIdx + 1) continue
        const prevY = Number.parseFloat(rows[i - 1].style.transform.replace(/[^0-9.-]/g, ''))
        const currY = Number.parseFloat(rows[i].style.transform.replace(/[^0-9.-]/g, ''))
        expect(currY).toBeGreaterThanOrEqual(prevY + rows[i - 1].offsetHeight)
      }
    } finally {
      document.documentElement.style.fontSize = prevFontSize
      if (offsetHeightDesc) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeightDesc)
      }
      if (prevFonts) {
        Object.defineProperty(document, 'fonts', prevFonts)
      } else {
        Reflect.deleteProperty(document, 'fonts')
      }
    }
  })

  it('preserves scroll offset via initialOffset when crossing the threshold while scrolled', () => {
    // Start at threshold (7 built-in + 33 system = 40 -> inline)
    const { rerender } = render(
      <Picker defaultOpen value="builtin:system" onValueChange={vi.fn()}>
        <Picker.Trigger>trigger</Picker.Trigger>
        <Picker.Content width={264}>
          <Picker.Search placeholder="Search fonts..." />
          <FontFamilyPickerList
            choice={{ kind: 'builtin', family: 'system' }}
            systemFonts={{
              status: 'ready',
              families: makeFonts(FONT_FAMILY_VIRTUALIZE_THRESHOLD - 7)
            }}
          />
        </Picker.Content>
      </Picker>
    )

    const listbox = screen.getByRole('listbox')
    listbox.scrollTop = 560

    rerender(
      <Picker defaultOpen value="builtin:system" onValueChange={vi.fn()}>
        <Picker.Trigger>trigger</Picker.Trigger>
        <Picker.Content width={264}>
          <Picker.Search placeholder="Search fonts..." />
          <FontFamilyPickerList
            choice={{ kind: 'builtin', family: 'system' }}
            systemFonts={{ status: 'ready', families: makeFonts(200) }}
          />
        </Picker.Content>
      </Picker>
    )

    const container = screen.getByTestId('font-family-picker-virtual')
    const indices = Array.from(container.querySelectorAll<HTMLElement>('[data-index]')).map((el) =>
      Number(el.dataset.index)
    )
    expect(indices).toContain(20)
    expect(indices).not.toContain(0)
  })

  it('keeps keyboard focus navigation clean under StrictMode and scrolls past padding without clipping', () => {
    const origScrollTo = HTMLElement.prototype.scrollTo
    HTMLElement.prototype.scrollTo = function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
      y?: number
    ): void {
      const nextTop = typeof options === 'number' ? (y ?? 0) : (options?.top ?? this.scrollTop)
      this.scrollTop = Math.max(0, nextTop)
    }

    try {
      render(
        <StrictMode>
          <Picker defaultOpen value="builtin:system" onValueChange={vi.fn()}>
            <Picker.Trigger>trigger</Picker.Trigger>
            <Picker.Content width={264} data-testid="strict-content">
              <Picker.Search placeholder="Search fonts..." />
              <FontFamilyPickerList
                choice={{ kind: 'builtin', family: 'system' }}
                systemFonts={{ status: 'ready', families: makeFonts(450) }}
              />
            </Picker.Content>
          </Picker>
        </StrictMode>
      )

      const content = screen.getByTestId('strict-content')
      const listbox = screen.getByRole('listbox')
      Object.defineProperty(listbox, 'clientHeight', { configurable: true, value: 288 })
      Object.defineProperty(listbox, 'scrollHeight', { configurable: true, value: 14_000 })
      content.focus()

      // Navigate down 14 selectable options past the 288px viewport fold.
      for (let i = 0; i < 14; i++) {
        fireEvent.keyDown(content, { key: 'ArrowDown' })
      }
      expect(document.activeElement).toHaveAttribute('data-font-key', 'system:Font Family 006')
      // Account for 4px top/bottom Picker.List padding + 2 headers + 1 separator + 14 items.
      expect(listbox.scrollTop + 288).toBeGreaterThanOrEqual(4 + 32 + 7 * 28 + 9 + 32 + 7 * 28 + 4)

      // Repeated Home -> End -> Home -> End works cleanly under StrictMode double-invoked updaters.
      fireEvent.keyDown(content, { key: 'End' })
      expect(document.activeElement).toHaveAttribute('data-font-key', 'system:Font Family 449')
      fireEvent.keyDown(content, { key: 'Home' })
      expect(document.activeElement).toHaveAttribute('data-font-key', 'builtin:system')
      fireEvent.keyDown(content, { key: 'End' })
      expect(document.activeElement).toHaveAttribute('data-font-key', 'system:Font Family 449')
    } finally {
      HTMLElement.prototype.scrollTo = origScrollTo
    }
  })

  it('opens from FontFamilyPicker trigger and commits a selected system font', async () => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(
      <FontFamilyPicker
        choice={{ kind: 'builtin', family: 'system' }}
        systemFonts={{ status: 'ready', families: makeFonts(450) }}
        onSelect={onSelect}
      />
    )

    await user.click(screen.getByLabelText('appearance.typography.fontFamily.label'))
    await screen.findByTestId('font-family-picker-virtual')

    await user.click(screen.getByRole('option', { name: 'Font Family 000' }))
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('system:Font Family 000'))
  })
})
