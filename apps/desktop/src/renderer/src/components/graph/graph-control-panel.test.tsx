import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { GRAPH_SETTINGS_DEFAULTS } from '@memry/contracts/graph-api'
import { GraphControlPanel } from './graph-control-panel'
import type { GraphFilterState } from '@/hooks/use-graph-filters'

const filterState: GraphFilterState = {
  showNotes: true,
  showTasks: true,
  showJournals: true,
  showProjects: true,
  showTags: true,
  showOrphans: true,
  showCanvasEdges: true,
  selectedTags: [],
  focusNodeId: null,
  focusDepth: 2,
  searchQuery: ''
}

let i18nEn: I18nInstance

beforeAll(async () => {
  i18nEn = await createRendererI18n({ locale: 'en' })
})

function renderPanel(): { gear: HTMLElement; drawer: HTMLElement; search: HTMLElement } {
  render(
    <I18nextProvider i18n={i18nEn}>
      <GraphControlPanel
        filterState={filterState}
        dispatch={vi.fn()}
        isFiltered={false}
        focusLabel={null}
        settings={GRAPH_SETTINGS_DEFAULTS}
        updateSettings={vi.fn()}
      />
    </I18nextProvider>
  )
  const gear = screen.getByTitle('Graph settings')
  const drawer = document.getElementById(gear.getAttribute('aria-controls') ?? '')
  if (!drawer) throw new Error('gear aria-controls does not name the drawer')
  return { gear, drawer, search: screen.getByPlaceholderText('Search nodes...') }
}

describe('GraphControlPanel drawer', () => {
  it('keeps the closed drawer inert and exposes the gear state', () => {
    const { gear, drawer, search } = renderPanel()

    expect(gear).toHaveAttribute('aria-expanded', 'false')
    expect(drawer).toHaveAttribute('inert')
    expect(drawer).toContainElement(search)

    fireEvent.click(gear)

    expect(gear).toHaveAttribute('aria-expanded', 'true')
    expect(drawer).not.toHaveAttribute('inert')

    fireEvent.click(gear)

    expect(gear).toHaveAttribute('aria-expanded', 'false')
    expect(drawer).toHaveAttribute('inert')
  })

  it('opens the drawer before Cmd+F focuses the search input', () => {
    const { drawer, search } = renderPanel()
    let inertAtFocus: boolean | null = null
    search.addEventListener('focus', () => {
      inertAtFocus = drawer.hasAttribute('inert')
    })

    fireEvent.keyDown(window, { key: 'f', metaKey: true })

    expect(inertAtFocus).toBe(false)
    expect(search).toHaveFocus()
  })
})
