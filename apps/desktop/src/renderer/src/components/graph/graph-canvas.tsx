import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { SigmaContainer, useSigma } from '@react-sigma/core'
import { useTheme } from 'next-themes'
import { useReducedMotionConfig } from 'motion/react'
import '@react-sigma/core/lib/style.css'
import type Graph from 'graphology'
import type { GraphDataResponse, GraphSettings, GraphViewState } from '@memry/contracts/graph-api'
import type { NodeDisplayData, EdgeDisplayData } from 'sigma/types'
import {
  buildGraphologyGraph,
  computeFocusSet,
  createGraphPositionCache,
  groupNodeId,
  keepsOwnEdgeColor,
  syncGraphologyGraph,
  tagOfTagNode,
  type BuildGraphOptions,
  type CollapsedGraphGroup,
  type GraphPositionCache
} from '@/lib/graph-builder'
import {
  categoryRankOf,
  GRAPH_GROUP_NONE_VAR,
  type GraphCategoryIndex
} from '@/lib/graph-categories'
import { graphLabelRenderedSizeThreshold } from '@/lib/graph-labels'
import {
  SIGMA_ALLOW_INVALID_CONTAINER,
  useRepaintSigmaWhenContainerRegainsWidth
} from '@/lib/sigma-refresh'
import { hasWebGLSupport } from '@/lib/webgl-support'
import { RESTORED_ALPHA, type GraphPhysicsOptions, type NodePosition } from '@/lib/graph-physics'
import { LayoutManager, type LayoutChangeHandler, type PhysicsHandle } from './physics-layout'
import { GraphPinMarkers } from './graph-pin-markers'
import type { GraphFilterState } from '@/hooks/use-graph-filters'
import { useTabActions } from '@/contexts/tabs'
import { useNoteMutations } from '@/hooks/use-notes-query'
import { useGraphEdits, type GraphEdits } from '@/hooks/use-graph-edits'
import { isEditableGraphNode, type GraphRelationLink } from '@/lib/graph-edits'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import { GraphEvents, type LinkDragState } from './graph-events'
import { GraphTooltip } from './graph-tooltip'
import { GraphContextMenu, type ContextMenuState } from './graph-context-menu'
import { GraphRenderUnavailable } from './graph-render-unavailable'
import { readEdgeAttrs, readNodeAttrs } from './graph-node-attrs'
import {
  HoverFadeAnimator,
  createDimmedColorCache,
  createGraphHoverState,
  type GraphHoverState
} from './graph-hover'

const ENTITY_TYPE_VISIBILITY: Record<string, keyof GraphFilterState> = {
  note: 'showNotes',
  journal: 'showJournals',
  task: 'showTasks',
  project: 'showProjects',
  tag: 'showTags'
}

function resolveGraphVar(varName: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || fallback
}

interface GraphCanvasProps {
  data: GraphDataResponse
  filterState: GraphFilterState
  graphSettings: GraphSettings
  /** Colouring and collapsed categories. Omitted means entity-type colours, nothing collapsed. */
  viewState?: Pick<GraphViewState, 'colorBy' | 'collapsedCategoryIds'>
  categoryIndex?: GraphCategoryIndex
  onFocusNode: (nodeId: string) => void
  /** A collapsed category's super-node was clicked or its menu asked to expand it. */
  onToggleCategory?: (categoryId: string) => void
  onClose?: () => void
  /** Positions to start from; read once, when the graph is built. */
  savedLayout?: Readonly<Record<string, NodePosition>> | null
  /** Called with every position when the force layout rests or a pin changes. */
  onLayoutChange?: LayoutChangeHandler
}

const RESTORED_PHYSICS_OPTIONS: GraphPhysicsOptions = { initialAlpha: RESTORED_ALPHA }
const NO_CATEGORIES: GraphCategoryIndex = { categories: [], rankByTag: new Map() }

export function GraphCanvas({
  data,
  filterState,
  graphSettings,
  viewState,
  categoryIndex = NO_CATEGORIES,
  onFocusNode,
  onToggleCategory,
  onClose,
  savedLayout,
  onLayoutChange
}: GraphCanvasProps): React.JSX.Element {
  const { resolvedTheme } = useTheme()
  // The app's Reduce motion setting (ThemeSyncManager's MotionConfig), else the OS preference.
  const reduceMotion = useReducedMotionConfig()
  const [webglAvailable] = useState(() => hasWebGLSupport())
  const [hoveredNode, setHoveredNode] = useState<string | null>(null)
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const hoverRef = useRef<GraphHoverState>(createGraphHoverState())
  const physicsHandleRef = useRef<PhysicsHandle | null>(null)
  const [linkDrag, setLinkDrag] = useState<LinkDragState | null>(null)
  const graphEdits = useGraphEdits()
  const { t } = useT('graph')

  const handleNodeGrab = useCallback((nodeId: string) => {
    physicsHandleRef.current?.grab(nodeId)
  }, [])

  const handleNodeDrag = useCallback((nodeId: string, x: number, y: number) => {
    physicsHandleRef.current?.drag(nodeId, x, y)
  }, [])

  // A drop pins the node where it landed; a plain click leaves it as it was.
  const handleNodeRelease = useCallback((nodeId: string, moved: boolean) => {
    if (moved) physicsHandleRef.current?.pin(nodeId)
    else physicsHandleRef.current?.release(nodeId)
  }, [])

  const handleUnpin = useCallback((nodeId: string) => {
    physicsHandleRef.current?.unpin(nodeId)
  }, [])

  const [physicsOptions] = useState(() =>
    savedLayout && Object.keys(savedLayout).length > 0 ? RESTORED_PHYSICS_OPTIONS : undefined
  )

  const dimmedColor = useMemo(
    () => resolveGraphVar('--graph-dimmed-node', '#e4e4de'),
    // oxlint-disable-next-line react/exhaustive-deps -- CSS variable updates on theme flip
    [resolvedTheme]
  )

  const softEdgeColor = useMemo(
    () => resolveGraphVar('--graph-edge-soft', '#d5d3cd'),
    // oxlint-disable-next-line react/exhaustive-deps -- CSS variable updates on theme flip
    [resolvedTheme]
  )

  const labelColor = useMemo(
    () => resolveGraphVar('--graph-label-color', '#1a1a1a'),
    // oxlint-disable-next-line react/exhaustive-deps -- CSS variable updates on theme flip
    [resolvedTheme]
  )

  const colorBy = viewState?.colorBy ?? 'type'
  const collapsedIds = viewState?.collapsedCategoryIds

  // Resolved per theme: the palette is CSS variables, and graphology stores
  // plain colour strings.
  const categoryColors = useMemo(
    () => categoryIndex.categories.map((category) => resolveGraphVar(category.colorVar, '#8c8c8c')),
    // oxlint-disable-next-line react/exhaustive-deps
    [categoryIndex, resolvedTheme]
  )
  const uncategorizedColor = useMemo(
    () => resolveGraphVar(GRAPH_GROUP_NONE_VAR, '#c4c2bc'),
    // oxlint-disable-next-line react/exhaustive-deps
    [resolvedTheme]
  )

  const collapsedGroups = useMemo<CollapsedGraphGroup[]>(() => {
    if (!collapsedIds || collapsedIds.length === 0) return []
    const collapsed = new Set(collapsedIds)
    return categoryIndex.categories.flatMap((category, index) =>
      collapsed.has(category.id)
        ? [
            {
              id: category.id,
              label: category.label,
              color: categoryColors[index],
              tags: category.tags
            }
          ]
        : []
    )
  }, [collapsedIds, categoryIndex, categoryColors])

  const graphBuildOptions: BuildGraphOptions = useMemo(
    () => ({ showTags: graphSettings.showTagEdges, collapsedGroups }),
    [graphSettings.showTagEdges, collapsedGroups]
  )

  const { graph, revision, positionCache } = useLiveGraph(
    data,
    graphBuildOptions,
    resolvedTheme,
    savedLayout
  )

  // The physics snapshot only covers nodes on screen. Members folded into a
  // collapsed category are off screen, so without this every save while
  // collapsed would forget where they sat.
  const dataRef = useRef(data)
  useEffect(() => {
    dataRef.current = data
  }, [data])
  const handleLayoutChange = useMemo<LayoutChangeHandler | undefined>(() => {
    if (!onLayoutChange) return undefined
    return (positions) => {
      if (positionCache.positions.size === 0) {
        onLayoutChange(positions)
        return
      }
      const known = graphNodeIds(dataRef.current)
      const merged: Record<string, NodePosition> = {}
      for (const [id, position] of positionCache.positions) {
        if (!graph.hasNode(id) && known.has(id)) merged[id] = position
      }
      onLayoutChange({ ...merged, ...positions })
    }
  }, [onLayoutChange, positionCache, graph])

  // A focused node folded into a collapsed category is represented by its
  // super-node; focusing on a node that is not on screen at all would hide
  // the whole graph.
  const focusNodeId = useMemo(() => {
    const focus = filterState.focusNodeId
    if (!focus || graph.hasNode(focus)) return focus
    // Same rule the builder folds by: the first collapsed group sharing a tag.
    const ownTag = tagOfTagNode(focus)
    const tags = ownTag !== null ? [ownTag] : (data.nodes.find((n) => n.id === focus)?.tags ?? [])
    const group = collapsedGroups.find((candidate) =>
      candidate.tags.some((tag) => tags.includes(tag))
    )
    return group && graph.hasNode(groupNodeId(group.id)) ? groupNodeId(group.id) : null
    // oxlint-disable-next-line react/exhaustive-deps
  }, [graph, revision, filterState.focusNodeId, data, collapsedGroups])

  const focusVisibleSet = useMemo(() => {
    if (!focusNodeId) return null
    return computeFocusSet(graph, focusNodeId, filterState.focusDepth)
    // `revision` is not read here — it marks the patch that changed the topology
    // this focus neighbourhood is derived from.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [graph, revision, focusNodeId, filterState.focusDepth])

  const searchLower = useMemo(
    () => filterState.searchQuery.toLowerCase(),
    [filterState.searchQuery]
  )

  const categoryColorOf = useCallback(
    (node: string, tags: readonly string[] | undefined): string => {
      const rank = categoryRankOf(node, tags, categoryIndex.rankByTag)
      return rank === undefined ? uncategorizedColor : categoryColors[rank]
    },
    [categoryIndex, categoryColors, uncategorizedColor]
  )

  const allEntityTypesVisible =
    filterState.showNotes &&
    filterState.showJournals &&
    filterState.showTasks &&
    filterState.showProjects &&
    filterState.showTags
  const showOrphans = filterState.showOrphans
  const showCanvasEdges = filterState.showCanvasEdges
  const selectedTagSet = useMemo(
    () => (filterState.selectedTags.length > 0 ? new Set(filterState.selectedTags) : null),
    [filterState.selectedTags]
  )
  const dimmedColorCache = useMemo(() => createDimmedColorCache(), [])

  // Sigma shallow-clones graph attributes (`Object.assign({}, getNodeAttributes(key))`)
  // before invoking reducers, so mutating `attrs` in place avoids 100k+ object allocations/frame.
  const nodeReducer = useCallback(
    (node: string, attrs: Record<string, unknown>): Partial<NodeDisplayData> => {
      const reduced = attrs as Partial<NodeDisplayData> & Record<string, unknown>
      const { nodeType, tags, isOrphan, label, isUnresolved } = readNodeAttrs(attrs)

      if (colorBy === 'tag-category' && nodeType !== 'group' && !isUnresolved) {
        reduced.color = categoryColorOf(node, tags)
      }

      if (!allEntityTypesVisible) {
        const visKey = ENTITY_TYPE_VISIBILITY[nodeType]
        if (visKey && !filterState[visKey]) {
          reduced.hidden = true
          return reduced
        }
      }

      if (!showOrphans && isOrphan) {
        reduced.hidden = true
        return reduced
      }

      if (selectedTagSet !== null) {
        let hasMatchingTag = false
        for (let i = 0; i < tags.length; i++) {
          if (selectedTagSet.has(tags[i])) {
            hasMatchingTag = true
            break
          }
        }
        if (!hasMatchingTag) {
          reduced.hidden = true
          return reduced
        }
      }

      if (focusVisibleSet !== null && !focusVisibleSet.has(node)) {
        reduced.hidden = true
        return reduced
      }

      if (searchLower && label?.toLowerCase().includes(searchLower)) {
        reduced.highlighted = true
        reduced.forceLabel = true
        reduced.zIndex = 1
        return reduced
      }

      const hover = hoverRef.current
      const activeHover = hover.target
      const fade = hover.fade
      if (!activeHover || fade === 0 || hover.neighbors === null) return reduced

      if (node === activeHover) {
        reduced.highlighted = true
        reduced.forceLabel = true
        reduced.zIndex = 1
        return reduced
      }

      if (hover.neighbors?.has(node)) return reduced

      const originalColor = reduced.color || '#999999'
      if (fade > 0.5) reduced.label = ''
      reduced.color = dimmedColorCache.dim(originalColor, dimmedColor, fade)
      reduced.zIndex = 0
      return reduced
    },
    [
      allEntityTypesVisible,
      showOrphans,
      selectedTagSet,
      filterState,
      focusVisibleSet,
      searchLower,
      dimmedColor,
      dimmedColorCache,
      colorBy,
      categoryColorOf
    ]
  )

  const edgeReducer = useCallback(
    (edge: string, attrs: Record<string, unknown>): Partial<EdgeDisplayData> => {
      if (!graph.hasEdge(edge)) return attrs
      const reduced = attrs as Partial<EdgeDisplayData> & Record<string, unknown>

      if (!showCanvasEdges && reduced.edgeType === 'canvas') {
        reduced.hidden = true
        return reduced
      }

      const hover = hoverRef.current
      const activeHover = hover.target
      const fade = hover.fade
      const hasActiveHover = activeHover !== null && fade > 0 && hover.neighbors !== null

      if (!allEntityTypesVisible || focusVisibleSet !== null || hasActiveHover) {
        const source = graph.source(edge)
        const target = graph.target(edge)

        if (!allEntityTypesVisible) {
          const sourceType = readNodeAttrs(graph.getNodeAttributes(source)).nodeType
          const sourceVisKey = ENTITY_TYPE_VISIBILITY[sourceType]
          if (sourceVisKey && !filterState[sourceVisKey]) {
            reduced.hidden = true
            return reduced
          }
          const targetType = readNodeAttrs(graph.getNodeAttributes(target)).nodeType
          const targetVisKey = ENTITY_TYPE_VISIBILITY[targetType]
          if (targetVisKey && !filterState[targetVisKey]) {
            reduced.hidden = true
            return reduced
          }
        }

        if (
          focusVisibleSet !== null &&
          (!focusVisibleSet.has(source) || !focusVisibleSet.has(target))
        ) {
          reduced.hidden = true
          return reduced
        }

        if (hasActiveHover) {
          if (source === activeHover || target === activeHover) {
            const baseSize = readEdgeAttrs(attrs).size ?? 1
            if (!keepsOwnEdgeColor(attrs)) reduced.color = softEdgeColor
            reduced.size = 1 + (baseSize + 1) * fade
            return reduced
          }
          reduced.hidden = true
          return reduced
        }
      }

      if (!keepsOwnEdgeColor(attrs)) reduced.color = softEdgeColor
      reduced.size = 1
      return reduced
    },
    [graph, showCanvasEdges, allEntityTypesVisible, filterState, focusVisibleSet, softEdgeColor]
  )

  const initialSigmaSettings = useMemo(
    () => ({
      nodeReducer,
      edgeReducer,
      labelRenderedSizeThreshold: graphLabelRenderedSizeThreshold(graphSettings.showLabels),
      labelColor: { color: labelColor },
      labelSize: 12,
      defaultEdgeType: 'line' as const,
      renderEdgeLabels: false,
      minEdgeThickness: 0.5,
      ...SIGMA_ALLOW_INVALID_CONTAINER
    }),
    // oxlint-disable-next-line react/exhaustive-deps
    []
  )

  const handleCloseContextMenu = useCallback(() => setContextMenu(null), [])

  const canStartLink = useCallback((nodeId: string) => isEditableGraphNode(graph, nodeId), [graph])

  const handleLinkDrop = useCallback(
    (sourceId: string, targetId: string) => {
      if (!isEditableGraphNode(graph, targetId)) {
        toast(t('edit.link-unsupported'))
        return
      }
      void graphEdits.linkNotes(sourceId, targetId, {
        source: nodeLabel(graph, sourceId, t('context-menu.untitled')),
        target: nodeLabel(graph, targetId, t('context-menu.untitled'))
      })
    },
    [graph, graphEdits, t]
  )

  if (!webglAvailable) return <GraphRenderUnavailable onClose={onClose} />

  return (
    <div className="relative h-full w-full">
      <SigmaContainer graph={graph} settings={initialSigmaSettings} className="h-full w-full">
        <SigmaSettingsSync
          graph={graph}
          nodeReducer={nodeReducer}
          edgeReducer={edgeReducer}
          showLabels={graphSettings.showLabels}
          labelColor={labelColor}
        />
        <HoverFadeAnimator
          graph={graph}
          hoveredNode={hoveredNode}
          hoverRef={hoverRef}
          reduceMotion={Boolean(reduceMotion)}
          revision={revision}
        />
        <LayoutManager
          layout={graphSettings.layout}
          animate={graphSettings.animateLayout && !reduceMotion}
          graph={graph}
          revision={revision}
          physicsHandleRef={physicsHandleRef}
          physicsOptions={physicsOptions}
          onLayoutChange={handleLayoutChange}
        />
        {graphSettings.layout === 'forceatlas2' && (
          <GraphPinMarkers graph={graph} color={labelColor} />
        )}
        <GraphEvents
          onHoverNode={setHoveredNode}
          onTooltipMove={setTooltipPos}
          onFocusNode={onFocusNode}
          onToggleCategory={onToggleCategory}
          onContextMenu={setContextMenu}
          onNodeGrab={handleNodeGrab}
          onNodeDrag={handleNodeDrag}
          onNodeRelease={handleNodeRelease}
          canStartLink={canStartLink}
          onLinkDrag={setLinkDrag}
          onLinkDrop={handleLinkDrop}
        />
      </SigmaContainer>
      {linkDrag && (
        <svg
          aria-hidden
          data-testid="graph-link-preview"
          className="pointer-events-none absolute inset-0 size-full text-foreground/60"
        >
          <line
            x1={linkDrag.fromX}
            y1={linkDrag.fromY}
            x2={linkDrag.x}
            y2={linkDrag.y}
            stroke="currentColor"
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
          <circle cx={linkDrag.x} cy={linkDrag.y} r={3} fill="currentColor" />
        </svg>
      )}
      {hoveredNode && tooltipPos && !contextMenu && !linkDrag && (
        <GraphTooltip nodeId={hoveredNode} graph={graph} x={tooltipPos.x} y={tooltipPos.y} />
      )}
      {contextMenu && (
        <ContextMenuWithTabAction
          menu={contextMenu}
          graph={graph}
          categoryIndex={categoryIndex}
          collapsedIds={collapsedIds}
          onFocusNode={onFocusNode}
          onUnpin={handleUnpin}
          graphEdits={graphEdits}
          onToggleCategory={onToggleCategory}
          onClose={handleCloseContextMenu}
        />
      )}
    </div>
  )
}

/**
 * One graphology instance for the lifetime of the canvas, patched in place as
 * data arrives.
 *
 * `SigmaContainer` recreates Sigma — and with it the WebGL context — whenever the
 * `graph` prop changes identity, and the layout restarts from a cold alpha. Every
 * note or task save invalidates the graph query, so rebuilding here meant a
 * renderer teardown and a full re-simulation per keystroke-debounce. Only a
 * remount (vault switch, tab close, reload) builds a fresh graph now.
 */
function useLiveGraph(
  data: GraphDataResponse,
  options: BuildGraphOptions,
  themeKey: string | undefined,
  savedLayout: Readonly<Record<string, NodePosition>> | null | undefined
): { graph: Graph; revision: number; positionCache: GraphPositionCache } {
  const [graph] = useState(() => buildGraphologyGraph(data, options, savedLayout))
  const [revision, setRevision] = useState(0)
  const appliedRef = useRef({ data, options, themeKey })
  // Where collapsed members sat, so expanding a category puts them back. Seeded
  // with the saved positions of nodes that start out folded into a category.
  const [positionCache] = useState(() => {
    const cache = createGraphPositionCache()
    for (const [id, position] of Object.entries(savedLayout ?? {})) {
      if (!graph.hasNode(id)) cache.positions.set(id, position)
    }
    return cache
  })

  /* oxlint-disable react-you-might-not-need-an-effect/no-adjust-state-on-prop-change,
     react-you-might-not-need-an-effect/no-event-handler,
     react-you-might-not-need-an-effect/no-chain-state-updates -- genuine external sync: the
     graphology instance sigma is bound to is mutated here, and the counter only records that it
     happened so the layout and the focus set can react. Patching during render would fire
     graphology's change events mid-render. */
  useEffect(() => {
    const applied = appliedRef.current
    // Nothing has arrived since the graph was built or last patched. `themeKey`
    // takes part because a theme flip re-resolves the CSS colour variables the
    // node and edge attributes were built from.
    if (applied.data === data && applied.options === options && applied.themeKey === themeKey) {
      return
    }
    appliedRef.current = { data, options, themeKey }
    if (syncGraphologyGraph(graph, data, options, positionCache).changed) {
      // oxlint-disable-next-line react/set-state-in-effect -- genuine external sync: graphology instance mutation; the counter only records that it changed
      setRevision((current) => current + 1)
    }
  }, [graph, data, options, themeKey, positionCache])
  /* oxlint-enable react-you-might-not-need-an-effect/no-adjust-state-on-prop-change,
     react-you-might-not-need-an-effect/no-event-handler,
     react-you-might-not-need-an-effect/no-chain-state-updates */

  return { graph, revision, positionCache }
}

/** Every node id `data` can put on screen: entities and their `tag:` nodes. */
function graphNodeIds(data: GraphDataResponse): Set<string> {
  const ids = new Set<string>()
  for (const node of data.nodes) {
    ids.add(node.id)
    for (const tag of node.tags) ids.add(`tag:${tag}`)
  }
  return ids
}

function nodeLabel(graph: Graph, nodeId: string, fallback: string): string {
  if (!graph.hasNode(nodeId)) return fallback
  return readNodeAttrs(graph.getNodeAttributes(nodeId)).label || fallback
}

function ContextMenuWithTabAction({
  menu,
  graph,
  categoryIndex,
  collapsedIds,
  onFocusNode,
  onUnpin,
  graphEdits,
  onToggleCategory,
  onClose
}: {
  menu: ContextMenuState
  graph: ReturnType<typeof buildGraphologyGraph>
  categoryIndex: GraphCategoryIndex
  collapsedIds: readonly string[] | undefined
  onFocusNode: (nodeId: string) => void
  onUnpin: (nodeId: string) => void
  graphEdits: GraphEdits
  onToggleCategory?: (categoryId: string) => void
  onClose: () => void
}): React.JSX.Element {
  const { openTab } = useTabActions()
  const { createNote } = useNoteMutations()
  const { t } = useT('graph')

  const handleOpenInTab = useCallback(
    (nodeId: string) => {
      if (!graph.hasNode(nodeId)) return
      const attrs = readNodeAttrs(graph.getNodeAttributes(nodeId))
      const nodeType = attrs.nodeType
      const tabTypeMap: Record<string, 'note' | 'journal' | 'tasks' | 'project'> = {
        note: 'note',
        journal: 'journal',
        task: 'tasks',
        project: 'project'
      }
      const tabType = tabTypeMap[nodeType]
      if (!tabType) return
      openTab({
        type: tabType,
        title: attrs.label || t('context-menu.untitled'),
        icon:
          tabType === 'note'
            ? 'file-text'
            : tabType === 'journal'
              ? 'book-open'
              : tabType === 'project'
                ? 'folder'
                : 'list-checks',
        path: `/${nodeType}/${nodeId}`,
        entityId: nodeId,
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    },
    [graph, openTab, t]
  )

  const handleCreateNote = useCallback(
    async (title: string) => {
      const result = await createNote.mutateAsync({ title })
      if (result.success && result.note) {
        openTab({
          type: 'note',
          title: result.note.title,
          icon: 'file-text',
          path: `/notes/${result.note.id}`,
          entityId: result.note.id,
          isPinned: false,
          isModified: false,
          isPreview: false,
          isDeleted: false
        })
      }
    },
    [createNote, openTab]
  )

  const untitled = t('context-menu.untitled')
  // A super-node offers "Expand"; a node whose category is expanded offers
  // "Collapse <category>".
  const categoryAction = useMemo(() => {
    if (!onToggleCategory || !graph.hasNode(menu.nodeId)) return null
    const attrs = readNodeAttrs(graph.getNodeAttributes(menu.nodeId))
    if (attrs.nodeType === 'group') {
      return {
        categoryId: attrs.categoryId,
        label: attrs.groupLabel,
        collapsed: true
      }
    }
    const rank = categoryRankOf(menu.nodeId, attrs.tags, categoryIndex.rankByTag)
    const category = rank === undefined ? undefined : categoryIndex.categories[rank]
    if (!category || collapsedIds?.includes(category.id)) return null
    return { categoryId: category.id, label: category.label, collapsed: false }
  }, [graph, menu.nodeId, categoryIndex, collapsedIds, onToggleCategory])

  return (
    <GraphContextMenu
      menu={menu}
      graph={graph}
      categoryAction={categoryAction}
      onToggleCategory={onToggleCategory}
      onFocusNode={onFocusNode}
      onOpenInTab={handleOpenInTab}
      onCreateNote={(...args) => void handleCreateNote(...args)}
      onUnpin={onUnpin}
      onLinkTo={(sourceId, targetId) =>
        void graphEdits.linkNotes(sourceId, targetId, {
          source: nodeLabel(graph, sourceId, untitled),
          target: nodeLabel(graph, targetId, untitled)
        })
      }
      onAddTag={(nodeId, tag) => void graphEdits.addTag(nodeId, tag)}
      onUnlink={(link: GraphRelationLink) =>
        void graphEdits.unlinkNotes(link.sourceId, link.targetId, {
          source: nodeLabel(graph, link.sourceId, untitled),
          target: nodeLabel(graph, link.targetId, untitled)
        })
      }
      onClose={onClose}
    />
  )
}

function SigmaSettingsSync({
  graph,
  nodeReducer,
  edgeReducer,
  showLabels,
  labelColor
}: {
  graph: Graph
  nodeReducer: (node: string, attrs: Record<string, unknown>) => Partial<NodeDisplayData>
  edgeReducer: (edge: string, attrs: Record<string, unknown>) => Partial<EdgeDisplayData>
  showLabels: boolean
  labelColor: string
}): null {
  const sigma = useSigma()
  useRepaintSigmaWhenContainerRegainsWidth(sigma)

  // SigmaContainer kills and recreates Sigma whenever the `graph` prop changes.
  // React runs child effects before the container's create effect, so useSigma()
  // can still hand us the OLD, killed instance. kill() empties nodePrograms but
  // keeps the graph reference, so any setSetting here schedules a refresh+render
  // that throws on the next frame ("nodePrograms[circle] is undefined"). The live
  // instance is the one holding the graph we rendered with; skip anything else.
  // Once the container commits the new Sigma, these effects re-run and apply.

  useEffect(() => {
    if (sigma.getGraph() !== graph) return
    sigma.setSetting('nodeReducer', nodeReducer)
  }, [sigma, graph, nodeReducer])

  useEffect(() => {
    if (sigma.getGraph() !== graph) return
    sigma.setSetting('edgeReducer', edgeReducer)
  }, [sigma, graph, edgeReducer])

  useEffect(() => {
    if (sigma.getGraph() !== graph) return
    sigma.setSetting('labelRenderedSizeThreshold', graphLabelRenderedSizeThreshold(showLabels))
  }, [sigma, graph, showLabels])

  useEffect(() => {
    if (sigma.getGraph() !== graph) return
    sigma.setSetting('labelColor', { color: labelColor })
  }, [sigma, graph, labelColor])

  return null
}
