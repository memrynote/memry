import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { toast } from 'sonner'
import { foldTag } from '@memry/shared/tag-fold'
import { useT } from '@memry/i18n/renderer'
import { useVaultScope } from '@/contexts/vault-scope'
import { useTabViewState } from '@/hooks/use-tab-view-state'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import {
  CALENDAR_VIEW_STATE_KEYS as keys,
  parseCalendarBoolean,
  parseImportedSourceIds,
  parseVisualTypes
} from '@/pages/calendar-view-state'
import type { AnchorRect } from './types'
import { VISUAL_TYPE_ORDER } from './visual-type-meta'

const facetsSchema = z.object({ projects: z.array(z.string()), tags: z.array(z.string()) })
const savedSchema = z.array(
  facetsSchema.extend({
    name: z.string(),
    native: z.boolean(),
    imported: z.boolean(),
    sources: z.array(z.string()).nullable(),
    types: z.array(z.enum(VISUAL_TYPE_ORDER))
  })
)
type Facets = z.infer<typeof facetsSchema>
type Saved = z.infer<typeof savedSchema>[number]
export type Scope = Omit<Saved, 'name'>
const empty: Facets = { projects: [], tags: [] }
export const allItems: Scope = {
  ...empty,
  native: true,
  imported: true,
  sources: null,
  types: VISUAL_TYPE_ORDER
}

export function matchesFacets(
  scope: Facets,
  projects: string[] = [],
  tags: string[] = []
): boolean {
  return (
    (!scope.projects.length || scope.projects.some((id) => projects.includes(id))) &&
    (!scope.tags.length ||
      scope.tags.some((tag) => tags.some((value) => foldTag(value) === foldTag(tag))))
  )
}

export function matchesScope(
  item: CalendarProjectionItem,
  scope: Scope,
  sources: string[] | null = scope.sources
): boolean {
  if (!scope.types.includes(item.visualType) || !matchesFacets(scope, item.projectIds, item.tags))
    return false
  if (item.source.provider !== null && !item.source.isMemryManaged) {
    return (
      scope.imported &&
      (!item.source.calendarSourceId ||
        sources === null ||
        sources.includes(item.source.calendarSourceId))
    )
  }
  return scope.native
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value))
}
function equal(a: Scope, b: Scope): boolean {
  return (
    a.native === b.native &&
    a.imported === b.imported &&
    sameSet(a.types, b.types) &&
    (a.sources && b.sources ? sameSet(a.sources, b.sources) : a.sources === b.sources) &&
    sameSet(a.projects, b.projects) &&
    sameSet(a.tags, b.tags)
  )
}

function subscribe(refresh: () => void): () => void {
  window.addEventListener('storage', refresh)
  window.addEventListener('calendar-views-changed', refresh)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener('calendar-views-changed', refresh)
  }
}
function parseFacets(raw: unknown): Facets | undefined {
  return facetsSchema.safeParse(raw).data
}

const facetsKey = 'calendarFacets'

export function dayPanelScope(state?: Record<string, unknown>): Scope | undefined {
  if (!state) return undefined
  const scope = {
    ...(parseFacets(state[facetsKey]) ?? empty),
    native: parseCalendarBoolean(state[keys.showMemryItems]) ?? allItems.native,
    imported: parseCalendarBoolean(state[keys.showImportedCalendars]) ?? allItems.imported,
    types: parseVisualTypes(state[keys.visualTypes]) ?? allItems.types,
    sources: parseImportedSourceIds(state[keys.importedSourceIds]) ?? null
  }
  return equal(scope, allItems) ? undefined : scope
}

export function useCalendarScope(
  current: Omit<Scope, keyof Facets>,
  selected: string[],
  items: CalendarProjectionItem[],
  restore: (scope: Scope) => void
) {
  const { t } = useT('calendar')
  const vault = useVaultScope()
  const key = 'calendar.views.v1:' + vault
  const raw = useSyncExternalStore(subscribe, () => (vault ? localStorage.getItem(key) : null))
  const saved = useMemo(() => {
    try {
      return savedSchema.parse(JSON.parse(raw ?? '[]'))
    } catch {
      return null
    }
  }, [raw])
  const [facets, setFacets] = useTabViewState({
    key: facetsKey,
    defaultValue: empty,
    parse: parseFacets
  })
  const { native, imported, sources, types } = current
  const scope = useMemo(
    () => ({ ...facets, native, imported, sources, types }),
    [facets, native, imported, sources, types]
  )
  const matches = useMemo(
    () => (item: CalendarProjectionItem) => matchesScope(item, scope, selected),
    [scope, selected]
  )
  const filtered = useMemo(() => items.filter(matches), [items, matches])
  const active = saved?.find((view) => equal(view, scope))
  const isAll = equal(allItems, scope)
  function apply(next: Scope) {
    setFacets({ projects: next.projects, tags: next.tags })
    restore(next)
  }
  function write(next: Saved[]): boolean {
    try {
      if (!vault || !saved || localStorage.getItem(key) !== raw)
        throw new Error('Calendar views changed')
      localStorage.setItem(key, JSON.stringify(next))
      window.dispatchEvent(new Event('calendar-views-changed'))
      return true
    } catch {
      toast.error(t('scope.failed'))
      return false
    }
  }
  return {
    scope,
    filtered,
    items,
    matches,
    active,
    isAll,
    saved: saved ?? [],
    apply,
    write,
    label: active?.name ?? t(isAll ? 'scope.all' : 'scope.custom')
  }
}

export const ImportedTagsContext = createContext<
  ((target: { item: CalendarProjectionItem; anchorRect: AnchorRect }) => void) | null
>(null)

export const CalendarScopeContext = createContext<ReturnType<typeof useCalendarScope> | null>(null)
export function useActiveCalendarScope() {
  return useContext(CalendarScopeContext)
}

export function toggleChoice<T extends string>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value]
}
