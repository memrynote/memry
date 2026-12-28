import * as React from 'react'
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useT } from '@memry/i18n/renderer'
import { useReducedMotionConfig } from 'motion/react'
import {
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  closestCorners,
  defaultDropAnimationSideEffects,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  type DropAnimation,
  type MeasuringConfiguration
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTabScrollRestore } from '@/hooks/use-tab-scroll-restore'
import { useTabViewState } from '@/hooks/use-tab-view-state'
import {
  DEFAULT_TAGS_HUB_VIEW,
  TAGS_HUB_SCROLL_KEY,
  TAGS_HUB_VIEW_STATE_KEYS,
  parseTagsHubQuery,
  parseTagsHubView,
  type TagsHubView
} from './tags-hub-view-state'
import { getActiveLocale } from '@/lib/active-locale'
import { Search } from '@/lib/icons'
import { useTagCategories, type HubTag } from '@/hooks/use-tag-categories'
import { useSidebarNavigation } from '@/hooks/use-sidebar-navigation'
import { CategoryBlock, CategoryDragChip } from '@/components/tags-hub/category-block'
import { TagChipContent } from '@/components/tags-hub/tag-chip-item'
import {
  TAGS_HUB_SECTION_VIRTUALIZE_THRESHOLD,
  VirtualizedCategorySections,
  type HubSection
} from '@/components/tags-hub/virtualized-category-sections'
import { InlineCreateRow } from '@/components/tags-hub/inline-create-row'
import { useTagSchemas } from '@/features/tag-fields/use-tag-schemas'
import { moveCategory, applyCategoryOrder, type HubState } from '@/components/tags-hub/reorder'
import {
  beginTagDrag,
  commitTagMove,
  previewContainerMove,
  resolveTagDrop,
  type OverTarget,
  type TagDragSession
} from '@/components/tags-hub/drag-session'
import { filterHub } from '@/components/tags-hub/filter'
import { buildAzTagList } from '@/components/tags-hub/az-tags'
import { AzList } from '@/components/tags-hub/az-list'
import { PresetOfferStrip } from '@/features/tag-fields/hub/PresetOfferStrip'

// Space picks up/drops a drag; Enter is left alone so focusing a chip and
// pressing Enter still opens it instead of starting a drag (dnd-kit's
// default `keyboardCodes` treats Enter the same as Space).
const keyboardCodes = {
  start: [KeyboardCode.Space],
  cancel: [KeyboardCode.Esc],
  end: [KeyboardCode.Space]
}

/**
 * Scopes collision detection to droppables the current drag can actually
 * accept, then prefers the pointer's own hit over nearest-neighbour guessing.
 *
 * The hub mixes three kinds of droppable — category sections, per-category
 * tag containers, and the chips themselves — and an unscoped `closestCenter`
 * happily matches a category section while the pointer sits inside a tag
 * container, which `onDragEnd` then rejects. Scoping first means a category
 * drag only ever sees categories and a tag drag only ever sees chips and
 * containers.
 *
 * Within a tag drag, chips are ranked ahead of the container holding them, so
 * hovering a chip inserts at that chip's index instead of falling through to
 * "append to the end of the category".
 */
const hubCollisionDetection: CollisionDetection = (args) => {
  const activeType = args.active.data.current?.type
  const droppableContainers = args.droppableContainers.filter((container) => {
    const type = container.data.current?.type
    return activeType === 'category'
      ? type === 'category'
      : type === 'tag' || type === 'tag-container'
  })

  const scoped = { ...args, droppableContainers }
  const pointerHits = pointerWithin(scoped)
  const collisions = pointerHits.length > 0 ? pointerHits : closestCorners(scoped)
  if (activeType === 'category') return collisions

  const typeById = new Map(droppableContainers.map((c) => [c.id, c.data.current?.type]))
  return collisions.toSorted(
    (a, b) => (typeById.get(a.id) === 'tag' ? 0 : 1) - (typeById.get(b.id) === 'tag' ? 0 : 1)
  )
}

// Stops dnd-kit's continuous droppable re-measuring while dragging. This does
// NOT freeze rects for the whole drag: dnd-kit still re-measures every
// droppable against the live DOM whenever the set of registered droppables
// changes, and the tag preview changes it on every category move (the chip
// unmounts from one `CategoryBlock` and mounts in another). The loop that
// reflow can cause is broken in `handleDragPreview`, below.
const hubMeasuring: MeasuringConfiguration = {
  droppable: { strategy: MeasuringStrategy.BeforeDragging }
}

const VIEW_TOGGLE_ITEM_CLASS =
  'h-6 rounded-[5px] border-none px-2.5 text-xs/4 font-medium text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-sm'

/** Debounce tab-state writes while typing so keystrokes do not re-render TabsContext. */
const SEARCH_PERSIST_DEBOUNCE_MS = 200

type ActiveDrag =
  | { kind: 'tag'; tag: HubTag }
  | { kind: 'category'; id: string; name: string; count: number }

function findHubTag(state: HubState, tag: string): HubTag | null {
  return (
    state.uncategorized.find((t) => t.tag === tag) ??
    state.categories.flatMap((c) => c.tags).find((t) => t.tag === tag) ??
    null
  )
}

export function TagsHubPage(): React.JSX.Element {
  const { t } = useT('notes')
  const {
    categories,
    uncategorized,
    isLoading,
    error,
    createCategory,
    renameCategory,
    deleteCategory,
    createTag,
    reorder
  } = useTagCategories()
  const { openSidebarItem } = useSidebarNavigation()
  // The app's Reduce motion setting (app-managers.tsx's MotionConfig), else the OS preference.
  const reduceMotion = useReducedMotionConfig()

  // What the list actually renders, standing in for the hook's data in two
  // consecutive phases of the same gesture: the live preview while a tag is
  // being dragged (so it can be seen landing before the pointer is released),
  // then the optimistic result while `reorder()` round-trips through IPC.
  // Cleared once that settles — on success the hook has already refetched the
  // real order, on failure the real, unchanged order takes back over.
  const [override, setOverride] = useState<HubState | null>(null)
  // `onDragEnd` needs the last preview `onDragOver` produced, and reading it
  // from `override` would race the render that applied it. The ref is the
  // authority; the state exists to trigger the render.
  const overrideRef = useRef<HubState | null>(null)
  const applyOverride = useCallback((next: HubState | null): void => {
    overrideRef.current = next
    setOverride(next)
  }, [])

  const dragSessionRef = useRef<TagDragSession | null>(null)
  // The drag offset at which the preview last moved the tag. See `handleDragPreview`.
  const lastPreviewDeltaRef = useRef<{ x: number; y: number } | null>(null)
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null)

  const [persistedQuery, setPersistedQuery] = useTabViewState<string>({
    key: TAGS_HUB_VIEW_STATE_KEYS.query,
    defaultValue: '',
    parse: parseTagsHubQuery
  })
  const [query, setQueryLocal] = useState(persistedQuery)
  const [syncedPersistedQuery, setSyncedPersistedQuery] = useState(persistedQuery)
  const [lastFlushedQuery, setLastFlushedQuery] = useState<string | null>(null)
  const [externalSyncEpoch, setExternalSyncEpoch] = useState(0)
  if (syncedPersistedQuery !== persistedQuery) {
    setSyncedPersistedQuery(persistedQuery)
    if (persistedQuery === lastFlushedQuery) {
      setLastFlushedQuery(null)
    } else {
      setLastFlushedQuery(null)
      setQueryLocal(persistedQuery)
      setExternalSyncEpoch((epoch) => epoch + 1)
    }
  }
  const pendingQueryRef = useRef<string | null>(null)
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useLayoutEffect(() => {
    if (externalSyncEpoch === 0) return
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current)
      persistTimerRef.current = null
    }
    pendingQueryRef.current = null
  }, [externalSyncEpoch])
  const setQuery = useCallback(
    (next: string): void => {
      setQueryLocal(next)
      pendingQueryRef.current = next
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current)
      persistTimerRef.current = setTimeout(() => {
        persistTimerRef.current = null
        const pending = pendingQueryRef.current
        pendingQueryRef.current = null
        if (pending !== null) {
          setLastFlushedQuery(pending)
          setPersistedQuery(pending)
        }
      }, SEARCH_PERSIST_DEBOUNCE_MS)
    },
    [setPersistedQuery]
  )
  useEffect(
    () => () => {
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current)
        persistTimerRef.current = null
      }
      // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-ref-to-parent -- unmount flush of a debounced tab-state write: the ref holds the query string, not a DOM node
      const pending = pendingQueryRef.current
      pendingQueryRef.current = null
      if (pending !== null) setPersistedQuery(pending)
    },
    [setPersistedQuery]
  )
  const deferredQuery = useDeferredValue(query)
  const isQueryActive = query.trim().length > 0
  const isSearching = deferredQuery.trim().length > 0
  const [view, setView] = useTabViewState<TagsHubView>({
    key: TAGS_HUB_VIEW_STATE_KEYS.view,
    defaultValue: DEFAULT_TAGS_HUB_VIEW,
    parse: parseTagsHubView
  })
  const isAz = view === 'az'
  const locale = getActiveLocale()
  const { data: tagSchemaSnapshot } = useTagSchemas()
  const hasFieldsLabel = t('tagFields.hub.hasFields')
  const uncategorizedLabel = t('tagsHub.uncategorized')

  // Radix puts the scrolling element INSIDE the root: `ScrollArea` renders a
  // viewport that owns the overflow, and the root never scrolls. The restore
  // hook takes a getter for exactly this — a ref on the root would attach the
  // listener to an element whose scrollTop is always 0.
  const scrollRootRef = useRef<HTMLDivElement>(null)
  const getScrollViewport = useCallback(
    () =>
      scrollRootRef.current?.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]') ??
      null,
    []
  )
  useTabScrollRestore({ getScrollElement: getScrollViewport, key: TAGS_HUB_SCROLL_KEY })

  const displayCategories = override?.categories ?? categories
  const displayUncategorized = override?.uncategorized ?? uncategorized

  const filtered = useMemo(
    () =>
      filterHub(
        { categories: displayCategories, uncategorized: displayUncategorized },
        deferredQuery
      ),
    [displayCategories, displayUncategorized, deferredQuery]
  )
  const filteredCategories = filtered.categories
  const filteredUncategorized = filtered.uncategorized
  const azTags = useMemo(
    () =>
      isAz
        ? buildAzTagList(
            { categories: displayCategories, uncategorized: displayUncategorized },
            deferredQuery,
            locale
          )
        : [],
    [isAz, displayCategories, displayUncategorized, deferredQuery, locale]
  )
  const hasResults = isAz
    ? azTags.length > 0
    : filteredCategories.length > 0 || filteredUncategorized.length > 0

  const sections = useMemo<HubSection[]>(() => {
    const list: HubSection[] = filteredCategories.map((category) => ({
      id: category.id,
      name: category.name,
      tags: category.tags
    }))
    if (!isSearching || filteredUncategorized.length > 0) {
      list.push({ id: null, name: uncategorizedLabel, tags: filteredUncategorized })
    }
    return list
  }, [filteredCategories, filteredUncategorized, isSearching, uncategorizedLabel])

  const totalVisibleTags = useMemo(
    () => sections.reduce((sum, section) => sum + section.tags.length, 0),
    [sections]
  )
  const shouldVirtualizeSections = totalVisibleTags > TAGS_HUB_SECTION_VIRTUALIZE_THRESHOLD

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5
      }
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes
    })
  )
  // A search query narrows the visible list to a subset — dragging within it
  // would make `reorder()` renumber sort orders against that subset, not the
  // real full list, corrupting order for anything filtered out of view. No
  // sensor means dnd-kit can't start a drag at all, and `handleDragEnd` bails
  // before touching `reorder()` even if a drag end event arrived some other
  // way.
  // The A-Z view has no order to rearrange and no category to drop into, so it
  // takes no drag either.
  const activeSensors = isQueryActive || isSearching || isAz ? [] : sensors

  const categoryIds = useMemo(() => filteredCategories.map((c) => c.id), [filteredCategories])
  const sortable = !isSearching && !isAz
  const activeDragTag = activeDrag?.kind === 'tag' ? activeDrag.tag.tag : null
  const activeDragCategoryId = activeDrag?.kind === 'category' ? activeDrag.id : null

  // The overlay is the only thing that follows the cursor. Its default drop
  // animation flies the ghost into the node it is replacing — which, because
  // the preview has already relocated the chip, is the slot at the
  // destination rather than the chip's original home.
  const dropAnimation: DropAnimation | null = reduceMotion
    ? null
    : {
        duration: 180,
        easing: 'ease-out',
        sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: '0.4' } } })
      }

  const handleTagOpen = useCallback(
    (tag: string): void => {
      openSidebarItem({ type: 'tag', title: tag, path: '/tags/' + tag, entityId: tag })
    },
    [openSidebarItem]
  )

  const handleRenameCategory = useCallback(
    (id: string, newName: string): void => {
      void renameCategory(id, newName)
    },
    [renameCategory]
  )

  const handleDeleteCategory = useCallback(
    (id: string): void => {
      void deleteCategory(id)
    },
    [deleteCategory]
  )

  const handleDragStart = useCallback(
    (event: DragStartEvent): void => {
      const activeData = event.active.data.current as { type?: string } | undefined
      const snapshot: HubState = {
        categories: displayCategories,
        uncategorized: displayUncategorized
      }

      if (activeData?.type === 'tag') {
        const tagName = String(event.active.id)
        const hubTag = findHubTag(snapshot, tagName)
        if (!hubTag) return
        dragSessionRef.current = beginTagDrag(snapshot, tagName)
        lastPreviewDeltaRef.current = null
        setActiveDrag({ kind: 'tag', tag: hubTag })
        // Seed the preview with the pre-drag arrangement so every later
        // `onDragOver` has a base to move the tag within.
        applyOverride(snapshot)
        return
      }

      if (activeData?.type === 'category') {
        const category = displayCategories.find((c) => c.id === event.active.id)
        if (!category) return
        setActiveDrag({
          kind: 'category',
          id: category.id,
          name: category.name,
          count: category.tags.length
        })
      }
    },
    [displayCategories, displayUncategorized, applyOverride]
  )

  // Tag drags preview as they go: the chip is moved into whatever category the
  // pointer is over, so the user watches it land instead of guessing. Only the
  // change of category is written to state — `previewContainerMove` explains
  // why previewing position *within* a category loops forever. Category drags
  // are left alone entirely; `verticalListSortingStrategy` already displaces
  // their neighbours, and moving them in state as well would fight it.
  //
  // Moving the chip reflows the page: a category row gains or loses a line, or
  // an empty category's hint box turns into a chip row. dnd-kit re-measures
  // every droppable when the chip re-mounts, so a pointer that has not moved
  // can now sit over a different category. Trace, pointer held still near the
  // boundary of an empty category B below category A:
  //
  //   over B -> chip moves A->B -> reflow, remeasure -> over A
  //          -> chip moves B->A -> reflow, remeasure -> over B -> ...
  //
  // Every step is a synchronous commit, so React throws "Maximum update depth
  // exceeded" (#185). A move is therefore only previewed at a drag offset the
  // preview has not already acted on: an `over` change that arrives without
  // the pointer moving was caused by our own reflow and is ignored.
  // `onDragMove` feeds the same function, so the ignored target is applied as
  // soon as the pointer moves again. Each preview now needs a new pointer or
  // keyboard event, so the loop cannot run on its own.
  //
  // `DragOverEvent` extends `DragMoveEvent`, so this serves both props.
  const handleDragPreview = useCallback(
    ({ over, delta }: DragMoveEvent): void => {
      const session = dragSessionRef.current
      if (!session || !over) return

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- dnd-kit data.current is untyped; only this page registers draggable data
      const overData = over.data.current as OverTarget | undefined
      if (!overData || (overData.type !== 'tag' && overData.type !== 'tag-container')) return

      const last = lastPreviewDeltaRef.current
      if (last && last.x === delta.x && last.y === delta.y) return

      const base = overrideRef.current ?? session.snapshot
      const next = previewContainerMove(base, session.tag, overData)
      if (!next) return
      lastPreviewDeltaRef.current = { x: delta.x, y: delta.y }
      applyOverride(next)
    },
    [applyOverride]
  )

  const handleDragCancel = useCallback((): void => {
    dragSessionRef.current = null
    lastPreviewDeltaRef.current = null
    setActiveDrag(null)
    applyOverride(null)
  }, [applyOverride])

  const handleDragEnd = useCallback(
    (event: DragEndEvent): void => {
      const session = dragSessionRef.current
      dragSessionRef.current = null
      lastPreviewDeltaRef.current = null
      setActiveDrag(null)

      // Belt-and-suspenders alongside `activeSensors`: even if a drag end
      // event arrives while a query is active, never let it reach
      // `reorder()` — reordering a filtered view would write sort orders
      // that don't reflect the real, unfiltered order.
      if (isQueryActive || isSearching || isAz) {
        applyOverride(null)
        return
      }

      const activeData = event.active.data.current as { type?: string } | undefined

      if (activeData?.type === 'category') {
        const overData = event.over?.data.current as { type?: string } | undefined
        if (!event.over || overData?.type !== 'category') {
          applyOverride(null)
          return
        }

        const fromIndex = displayCategories.findIndex((c) => c.id === event.active.id)
        const toIndex = displayCategories.findIndex((c) => c.id === event.over?.id)
        if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) {
          applyOverride(null)
          return
        }

        const result = moveCategory(displayCategories, fromIndex, toIndex)
        if (result.length === 0) {
          applyOverride(null)
          return
        }

        applyOverride({
          categories: applyCategoryOrder(displayCategories, result),
          uncategorized: displayUncategorized
        })
        void reorder({ categories: result }).finally(() => applyOverride(null))
        return
      }

      // Tag drag. Normally the preview already holds the final arrangement
      // and only has to be turned into persisted assignments, computed
      // against the session's pre-drag snapshot — see `drag-session.ts` for
      // why the preview must not itself be the input. When the drag ended
      // before any `onDragOver` ran, there is no preview to read and the
      // final collision is resolved directly instead.
      const preview = overrideRef.current
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- dnd-kit data.current is untyped; only this page registers draggable data
      const overData = event.over?.data.current as OverTarget | undefined
      const isTagTarget = overData && (overData.type === 'tag' || overData.type === 'tag-container')
      const assignments =
        session && preview
          ? commitTagMove(session, preview, isTagTarget ? overData : undefined)
          : isTagTarget
            ? resolveTagDrop(
                { categories: displayCategories, uncategorized: displayUncategorized },
                String(event.active.id),
                overData
              )
            : []

      if (assignments.length === 0) {
        applyOverride(null)
        return
      }

      // The preview stays on screen as the optimistic state until the write
      // settles, so nothing snaps back mid-flight.
      void reorder({ tags: assignments }).finally(() => applyOverride(null))
    },
    [
      isQueryActive,
      isSearching,
      isAz,
      displayCategories,
      displayUncategorized,
      reorder,
      applyOverride
    ]
  )

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') setQuery('')
  }

  if (error) {
    return <div className="p-6 text-sm text-destructive">{error}</div>
  }

  return (
    <ScrollArea ref={scrollRootRef} className="h-full">
      {/* Full-bleed, not a centred measure: the column spans the window so
          section rules run the full width, while the content inside it stays
          on the start edge. Vertical rhythm comes from each section's own
          `border-t py-[22px]`, so this column deliberately has no `gap`. The
          leading section drops its rule (`isFirst`) so the list starts
          directly under the action bar instead of behind a stray divider. */}
      <div className="flex w-full flex-col px-10 pt-6 pb-10">
        {isLoading ? (
          <div className="text-sm text-muted-foreground">{t('tagsHub.loading')}</div>
        ) : (
          <>
            <DndContext
              sensors={activeSensors}
              collisionDetection={hubCollisionDetection}
              measuring={hubMeasuring}
              onDragStart={handleDragStart}
              onDragMove={handleDragPreview}
              onDragOver={handleDragPreview}
              onDragCancel={handleDragCancel}
              onDragEnd={handleDragEnd}
            >
              {/* One action bar leads the page: create affordances and search
                  sit together, above the list, so both stay reachable without
                  scrolling past every category. `items-start` keeps the search
                  field pinned to the top row when the create affordance
                  expands into a name input plus colour palette. */}
              <div className="flex flex-wrap items-start gap-2 pb-[22px]">
                <InlineCreateRow onCreateCategory={createCategory} onCreateTag={createTag} />
                <div className="relative shrink-0">
                  <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  {/* Chromeless until it matters: nothing but the icon and
                      placeholder on the page background, earning a hairline
                      only while focused. The border is always there but
                      transparent, so gaining it shifts nothing; `border-ring`
                      is a neutral grey, so focus stays perceivable without
                      shouting. */}
                  <input
                    type="text"
                    aria-label={t('tagsHub.search.placeholder')}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder={t('tagsHub.search.placeholder')}
                    className="h-8 w-[240px] rounded-md border border-transparent bg-transparent ps-8 pe-2.5 text-xs placeholder:text-muted-foreground transition-colors focus:border-ring focus:outline-none"
                  />
                </div>
                {/* Segmented view switch, pinned to the inline end so the
                    create and search controls keep their place in both views.
                    Radix reports '' when the pressed item is pressed again; a
                    view always stays selected. */}
                <ToggleGroup
                  type="single"
                  value={view}
                  aria-label={t('tagsHub.view.label')}
                  onValueChange={(next) => {
                    const parsed = parseTagsHubView(next)
                    if (parsed) setView(parsed)
                  }}
                  className="ms-auto mt-0.5 shrink-0 gap-0.5 rounded-md bg-muted p-0.5"
                >
                  <ToggleGroupItem value="categories" className={VIEW_TOGGLE_ITEM_CLASS}>
                    {t('tagsHub.view.categories')}
                  </ToggleGroupItem>
                  <ToggleGroupItem value="az" className={VIEW_TOGGLE_ITEM_CLASS}>
                    {t('tagsHub.view.az')}
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              {!isSearching && <PresetOfferStrip />}
              {isSearching && !hasResults ? (
                <div className="border-t border-border py-[22px] text-sm text-muted-foreground">
                  {t('tagsHub.search.empty')}
                </div>
              ) : isAz ? (
                <AzList
                  tags={azTags}
                  onTagOpen={handleTagOpen}
                  schemaSnapshot={tagSchemaSnapshot}
                  hasFieldsLabel={hasFieldsLabel}
                  getScrollElement={getScrollViewport}
                />
              ) : shouldVirtualizeSections ? (
                sortable ? (
                  <SortableContext items={categoryIds} strategy={verticalListSortingStrategy}>
                    <VirtualizedCategorySections
                      sections={sections}
                      sortable
                      schemaSnapshot={tagSchemaSnapshot}
                      hasFieldsLabel={hasFieldsLabel}
                      getScrollElement={getScrollViewport}
                      activeDragCategoryId={activeDragCategoryId}
                      activeDragTag={activeDragTag}
                      onTagOpen={handleTagOpen}
                      onRenameCategory={handleRenameCategory}
                      onDeleteCategory={handleDeleteCategory}
                    />
                  </SortableContext>
                ) : (
                  <VirtualizedCategorySections
                    sections={sections}
                    sortable={false}
                    schemaSnapshot={tagSchemaSnapshot}
                    hasFieldsLabel={hasFieldsLabel}
                    getScrollElement={getScrollViewport}
                    activeDragCategoryId={null}
                    activeDragTag={null}
                    onTagOpen={handleTagOpen}
                    onRenameCategory={handleRenameCategory}
                    onDeleteCategory={handleDeleteCategory}
                  />
                )
              ) : sortable ? (
                <>
                  <SortableContext items={categoryIds} strategy={verticalListSortingStrategy}>
                    {filteredCategories.map((category, index) => (
                      <CategoryBlock
                        key={category.id}
                        id={category.id}
                        name={category.name}
                        tags={category.tags}
                        isFirst={index === 0}
                        sortable
                        schemaSnapshot={tagSchemaSnapshot}
                        hasFieldsLabel={hasFieldsLabel}
                        getScrollElement={getScrollViewport}
                        activeDragTag={activeDragTag}
                        onTagOpen={handleTagOpen}
                        onRename={handleRenameCategory}
                        onDelete={handleDeleteCategory}
                      />
                    ))}
                  </SortableContext>
                  <CategoryBlock
                    id={null}
                    name={uncategorizedLabel}
                    tags={filteredUncategorized}
                    isFirst={filteredCategories.length === 0}
                    sortable
                    schemaSnapshot={tagSchemaSnapshot}
                    hasFieldsLabel={hasFieldsLabel}
                    getScrollElement={getScrollViewport}
                    activeDragTag={activeDragTag}
                    onTagOpen={handleTagOpen}
                  />
                </>
              ) : (
                <>
                  {filteredCategories.map((category, index) => (
                    <CategoryBlock
                      key={category.id}
                      id={category.id}
                      name={category.name}
                      tags={category.tags}
                      isFirst={index === 0}
                      sortable={false}
                      schemaSnapshot={tagSchemaSnapshot}
                      hasFieldsLabel={hasFieldsLabel}
                      getScrollElement={getScrollViewport}
                      onTagOpen={handleTagOpen}
                      onRename={handleRenameCategory}
                      onDelete={handleDeleteCategory}
                    />
                  ))}
                  {filteredUncategorized.length > 0 && (
                    <CategoryBlock
                      id={null}
                      name={uncategorizedLabel}
                      tags={filteredUncategorized}
                      isFirst={filteredCategories.length === 0}
                      sortable={false}
                      schemaSnapshot={tagSchemaSnapshot}
                      hasFieldsLabel={hasFieldsLabel}
                      getScrollElement={getScrollViewport}
                      onTagOpen={handleTagOpen}
                    />
                  )}
                </>
              )}
              {/* The lifted ghost: a calm 5% scale and a shadow, no tilt —
                  a tag chip is small enough that rotation reads as novelty
                  rather than weight. */}
              <DragOverlay dropAnimation={dropAnimation}>
                {activeDrag?.kind === 'tag' ? (
                  <TagChipContent tag={activeDrag.tag} className="scale-105 shadow-lg" />
                ) : activeDrag?.kind === 'category' ? (
                  <CategoryDragChip name={activeDrag.name} count={activeDrag.count} />
                ) : null}
              </DragOverlay>
            </DndContext>
          </>
        )}
      </div>
    </ScrollArea>
  )
}

export default TagsHubPage
