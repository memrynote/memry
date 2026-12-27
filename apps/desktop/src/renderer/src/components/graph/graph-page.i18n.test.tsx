import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { GRAPH_SETTINGS_DEFAULTS, GRAPH_VIEW_STATE_DEFAULTS } from '@memry/contracts/graph-api'
import { GraphPage } from './graph-page'
import type { GraphFilterState } from '@/hooks/use-graph-filters'
import type { GraphDataResponse } from '@memry/contracts/graph-api'

const graphHookMocks = vi.hoisted(() => ({
  useGraphData: vi.fn(),
  useGraphReactivity: vi.fn(),
  useGraphFilters: vi.fn(),
  useGraphSettings: vi.fn(),
  useGraphViews: vi.fn(),
  useTagCategories: vi.fn()
}))

const renderingMocks = vi.hoisted(() => ({
  webglAvailable: true,
  panelProps: null as null | Record<string, any>,
  canvasProps: null as null | Record<string, any>
}))

vi.mock('@/hooks/use-graph-data', () => ({
  useGraphData: graphHookMocks.useGraphData,
  useGraphReactivity: graphHookMocks.useGraphReactivity
}))

vi.mock('@/hooks/use-graph-filters', () => ({
  useGraphFilters: graphHookMocks.useGraphFilters,
  isGraphFiltered: () => false
}))

vi.mock('@/hooks/use-graph-views', () => ({
  useGraphViews: graphHookMocks.useGraphViews
}))

vi.mock('@/hooks/use-tag-categories', () => ({
  useTagCategories: graphHookMocks.useTagCategories
}))

vi.mock('@/hooks/use-graph-layout', () => ({
  useGraphLayout: () => ({ layout: null, isLoading: false }),
  useGraphLayoutActions: () => ({ save: vi.fn(), clear: vi.fn() })
}))

vi.mock('@/hooks/use-graph-settings', () => ({
  useGraphSettings: graphHookMocks.useGraphSettings
}))

vi.mock('@/lib/webgl-support', () => ({
  hasWebGLSupport: () => renderingMocks.webglAvailable
}))

vi.mock('./graph-canvas', () => ({
  GraphCanvas: (props: Record<string, any>) => {
    renderingMocks.canvasProps = props
    return <div data-testid="graph-canvas" />
  }
}))

vi.mock('./graph-views-menu', () => ({
  GraphViewsMenu: () => null
}))

vi.mock('./graph-control-panel', () => ({
  GraphControlPanel: (props: Record<string, any>) => {
    renderingMocks.panelProps = props
    return <div data-testid="graph-control-panel" />
  }
}))

const defaultFilterState: GraphFilterState = {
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

beforeEach(() => {
  renderingMocks.webglAvailable = true
  graphHookMocks.useGraphData.mockReturnValue({
    data: null,
    isLoading: false,
    error: null,
    refetch: vi.fn()
  })
  graphHookMocks.useGraphFilters.mockReturnValue({
    viewState: { ...GRAPH_VIEW_STATE_DEFAULTS, filters: defaultFilterState },
    activeViewId: null,
    filterState: defaultFilterState,
    dispatch: vi.fn(),
    isFiltered: false,
    setColorBy: vi.fn(),
    toggleCollapsed: vi.fn(),
    applyView: vi.fn()
  })
  graphHookMocks.useGraphViews.mockReturnValue({
    views: [],
    lastState: null,
    isLoading: false,
    saveView: vi.fn(),
    updateView: vi.fn(),
    deleteView: vi.fn(),
    rememberState: vi.fn()
  })
  graphHookMocks.useTagCategories.mockReturnValue({ categories: [], isLoading: false })
  graphHookMocks.useGraphSettings.mockReturnValue({
    settings: GRAPH_SETTINGS_DEFAULTS,
    updateSettings: vi.fn()
  })
})

function renderPage(): void {
  render(
    <I18nextProvider i18n={i18nEn}>
      <GraphPage />
    </I18nextProvider>
  )
}

function graphData(data: GraphDataResponse): GraphDataResponse {
  return data
}

describe('GraphPage i18n', () => {
  it('offers a close action when the device cannot render WebGL', () => {
    renderingMocks.webglAvailable = false
    const onClose = vi.fn()

    render(
      <I18nextProvider i18n={i18nEn}>
        <GraphPage onClose={onClose} />
      </I18nextProvider>
    )

    expect(screen.getByText("Graph isn't available on this device")).toBeInTheDocument()
    expect(screen.queryByTestId('graph-control-panel')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('renders loading state copy', () => {
    graphHookMocks.useGraphData.mockReturnValue({
      data: null,
      isLoading: true,
      error: null,
      refetch: vi.fn()
    })

    renderPage()

    expect(screen.getByText('Loading graph...')).toBeInTheDocument()
  })

  it('renders error state copy', () => {
    graphHookMocks.useGraphData.mockReturnValue({
      data: null,
      isLoading: false,
      error: new Error('boom'),
      refetch: vi.fn()
    })

    renderPage()

    expect(screen.getByText('Failed to load graph data')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('renders empty state copy', () => {
    graphHookMocks.useGraphData.mockReturnValue({
      data: graphData({ nodes: [], edges: [] }),
      isLoading: false,
      error: null,
      refetch: vi.fn()
    })

    renderPage()

    expect(screen.getByText('Your knowledge graph')).toBeInTheDocument()
    expect(screen.getByText('Link your notes')).toBeInTheDocument()
    expect(screen.getByText('Discover patterns')).toBeInTheDocument()
  })

  it('renders graph aria copy and screen-reader node list label', () => {
    graphHookMocks.useGraphData.mockReturnValue({
      data: graphData({
        nodes: [
          {
            id: 'note-1',
            type: 'note',
            label: 'Alpha',
            tags: [],
            wordCount: 0,
            connectionCount: 1,
            emoji: null,
            color: '#000000',
            isOrphan: false,
            isUnresolved: false
          }
        ],
        edges: [
          {
            id: 'edge-1',
            source: 'note-1',
            target: 'task-1',
            type: 'task-note',
            weight: 1
          }
        ]
      }),
      isLoading: false,
      error: null,
      refetch: vi.fn()
    })

    renderPage()

    expect(
      screen.getByRole('img', {
        name: 'Knowledge graph with 1 node and 1 connection: 1 note.'
      })
    ).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Graph nodes' })
    expect(list).toBeInTheDocument()
    expect(list).not.toHaveAttribute('aria-describedby')
  })

  describe('accessible node list scaling', () => {
    function buildNodes(count: number): GraphDataResponse['nodes'] {
      return Array.from({ length: count }, (_, index) => ({
        id: `note-${index}`,
        type: 'note' as const,
        label: index === count - 1 ? 'Deep Needle Note' : `Note ${index}`,
        tags: [],
        wordCount: 10,
        connectionCount: 1,
        emoji: null,
        color: '#000000',
        isOrphan: false,
        isUnresolved: false
      }))
    }

    it('bounds hidden sr-only list items on large graphs while keeping the full summary', () => {
      graphHookMocks.useGraphData.mockReturnValue({
        data: graphData({ nodes: buildNodes(2000), edges: [] }),
        isLoading: false,
        error: null,
        refetch: vi.fn()
      })

      renderPage()

      expect(
        screen.getByRole('img', {
          name: 'Knowledge graph with 2,000 nodes and 0 connections: 2000 notes.'
        })
      ).toBeInTheDocument()
      const list = screen.getByRole('list', { name: 'Graph nodes' })
      const items = list.querySelectorAll('li')
      expect(items.length).toBeGreaterThan(0)
      expect(items.length).toBeLessThanOrEqual(50)
      expect(list).toHaveAccessibleDescription('50 of 2,000 items')
    })

    it('surfaces matching nodes beyond the cap when graph search is active and reports truncated match count', () => {
      const filters = { ...defaultFilterState, searchQuery: 'needle' }
      graphHookMocks.useGraphData.mockReturnValue({
        data: graphData({ nodes: buildNodes(2000), edges: [] }),
        isLoading: false,
        error: null,
        refetch: vi.fn()
      })
      graphHookMocks.useGraphFilters.mockReturnValue({
        viewState: { ...GRAPH_VIEW_STATE_DEFAULTS, filters },
        activeViewId: null,
        filterState: filters,
        dispatch: vi.fn(),
        isFiltered: true,
        setColorBy: vi.fn(),
        toggleCollapsed: vi.fn(),
        applyView: vi.fn()
      })

      const { rerender } = render(
        <I18nextProvider i18n={i18nEn}>
          <GraphPage />
        </I18nextProvider>
      )

      const list = screen.getByRole('list', { name: 'Graph nodes' })
      expect(list.querySelectorAll('li')).toHaveLength(1)
      expect(list).toHaveTextContent('Deep Needle Note (note)')
      expect(list).not.toHaveAttribute('aria-describedby')

      // Broad search matching > 50 nodes reports shown-vs-total matched count.
      const broadFilters = { ...defaultFilterState, searchQuery: 'note 1' }
      graphHookMocks.useGraphFilters.mockReturnValue({
        viewState: { ...GRAPH_VIEW_STATE_DEFAULTS, filters: broadFilters },
        activeViewId: null,
        filterState: broadFilters,
        dispatch: vi.fn(),
        isFiltered: true,
        setColorBy: vi.fn(),
        toggleCollapsed: vi.fn(),
        applyView: vi.fn()
      })

      rerender(
        <I18nextProvider i18n={i18nEn}>
          <GraphPage />
        </I18nextProvider>
      )

      const broadList = screen.getByRole('list', { name: 'Graph nodes' })
      expect(broadList.querySelectorAll('li')).toHaveLength(50)
      expect(broadList).toHaveAccessibleDescription('50 of 1,110 items')
    })

    it('does not re-translate all nodes when toggling a graph filter', () => {
      const nodes = buildNodes(2000)
      const data = graphData({ nodes, edges: [] })
      graphHookMocks.useGraphData.mockReturnValue({
        data,
        isLoading: false,
        error: null,
        refetch: vi.fn()
      })

      const { rerender } = render(
        <I18nextProvider i18n={i18nEn}>
          <GraphPage />
        </I18nextProvider>
      )

      const tSpy = vi.spyOn(i18nEn, 't')
      const nextFilters = { ...defaultFilterState, showOrphans: false }
      graphHookMocks.useGraphFilters.mockReturnValue({
        viewState: { ...GRAPH_VIEW_STATE_DEFAULTS, filters: nextFilters },
        activeViewId: null,
        filterState: nextFilters,
        dispatch: vi.fn(),
        isFiltered: true,
        setColorBy: vi.fn(),
        toggleCollapsed: vi.fn(),
        applyView: vi.fn()
      })

      rerender(
        <I18nextProvider i18n={i18nEn}>
          <GraphPage />
        </I18nextProvider>
      )

      expect(tSpy.mock.calls.length).toBeLessThan(10)
      tSpy.mockRestore()
    })
  })

  describe('saved views wiring', () => {
    const noteNode = {
      id: 'note-1',
      type: 'note' as const,
      label: 'Alpha',
      tags: ['job'],
      wordCount: 0,
      connectionCount: 0,
      emoji: null,
      color: '#000000',
      isOrphan: false,
      isUnresolved: false
    }
    const savedView = {
      id: 'v1',
      name: 'Work',
      state: GRAPH_VIEW_STATE_DEFAULTS,
      layout: 'circular' as const,
      createdAt: '',
      updatedAt: ''
    }

    function setup(
      filterOverrides: Partial<GraphFilterState> = {},
      activeViewId: string | null = null
    ) {
      const filters = { ...defaultFilterState, ...filterOverrides }
      const hooks = {
        applyView: vi.fn(),
        saveView: vi.fn(() => savedView),
        updateView: vi.fn(),
        deleteView: vi.fn(),
        rememberState: vi.fn(),
        updateSettings: vi.fn()
      }
      graphHookMocks.useGraphData.mockReturnValue({
        data: graphData({ nodes: [noteNode], edges: [] }),
        isLoading: false,
        error: null,
        refetch: vi.fn()
      })
      graphHookMocks.useGraphFilters.mockReturnValue({
        viewState: { ...GRAPH_VIEW_STATE_DEFAULTS, filters },
        activeViewId,
        filterState: filters,
        dispatch: vi.fn(),
        isFiltered: false,
        setColorBy: vi.fn(),
        toggleCollapsed: vi.fn(),
        applyView: hooks.applyView
      })
      graphHookMocks.useGraphViews.mockReturnValue({
        views: [savedView],
        lastState: null,
        isLoading: false,
        saveView: hooks.saveView,
        updateView: hooks.updateView,
        deleteView: hooks.deleteView,
        rememberState: hooks.rememberState
      })
      graphHookMocks.useGraphSettings.mockReturnValue({
        settings: GRAPH_SETTINGS_DEFAULTS,
        updateSettings: hooks.updateSettings
      })
      graphHookMocks.useTagCategories.mockReturnValue({
        categories: [{ id: 'work', name: 'Work', sortOrder: 0, tags: [{ tag: 'job' }] }],
        isLoading: false
      })
      const view = render(
        <I18nextProvider i18n={i18nEn}>
          <GraphPage />
        </I18nextProvider>
      )
      return { hooks, view, menu: renderingMocks.panelProps!.viewsMenu.props }
    }

    it('counts category members and drops a focus on a node that no longer exists', () => {
      setup({ focusNodeId: 'deleted-note' })
      expect(renderingMocks.panelProps!.categories).toMatchObject([{ id: 'work', count: 1 }])
      expect(renderingMocks.canvasProps!.filterState.focusNodeId).toBeNull()
    })

    it('applies, saves, updates and deletes views', () => {
      const { hooks, menu } = setup({}, 'v1')
      expect(menu.activeView).toBe(savedView)
      // The saved view uses a circular layout; the current one does not.
      expect(menu.isModified).toBe(true)

      menu.onApply(savedView)
      expect(hooks.applyView).toHaveBeenCalledWith(savedView.state, 'v1')
      expect(hooks.updateSettings).toHaveBeenCalledWith({ layout: 'circular' })

      expect(menu.onSaveAs('Work')).toBe(true)
      expect(hooks.saveView).toHaveBeenCalledWith('Work', expect.any(Object), 'forceatlas2')
      expect(hooks.applyView).toHaveBeenLastCalledWith(expect.any(Object), 'v1')

      menu.onUpdate(savedView)
      expect(hooks.updateView).toHaveBeenCalledWith('v1', expect.any(Object), 'forceatlas2')

      menu.onDelete(savedView)
      expect(hooks.deleteView).toHaveBeenCalledWith('v1')
      expect(hooks.applyView).toHaveBeenLastCalledWith(expect.any(Object), null)
    })

    it('reports a failed save and remembers the state on unmount', () => {
      const { hooks, menu, view } = setup()
      hooks.saveView.mockReturnValueOnce(null as never)
      expect(menu.onSaveAs('Work')).toBe(false)
      expect(hooks.rememberState).not.toHaveBeenCalled()
      view.unmount()
      expect(hooks.rememberState).toHaveBeenCalledOnce()
    })
  })
})
