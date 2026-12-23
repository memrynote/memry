import { useMemo } from 'react'

import { X, Star } from '@/lib/icons'
import { cn } from '@/lib/utils'
import type { TaskFilters, Project } from '@/data/tasks-data'
import { dueDateFilterLabel } from '@/data/tasks-data'
import { priorityConfig } from '@/data/task-model'
import { getActiveLocale } from '@/lib/active-locale'
import { useT } from '@memry/i18n/renderer'
import type { TaskNoteIndex } from '@/lib/task-note-index'
import { LocationIcon } from './filter-panels/location-panel'
import { RuleSummaryPill } from './advanced/rule-summary'

interface ActiveFiltersBarProps {
  filters: TaskFilters
  projects: Project[]
  /** Resolves note ids to titles for the Location pill. */
  noteIndex?: TaskNoteIndex
  onUpdateFilters: (updates: Partial<TaskFilters>) => void
  onClearAll: () => void
  /** Opens the advanced filter, from the rules pill. */
  onEditRules?: () => void
  onSaveFilter?: () => void
  isSaved?: boolean
  className?: string
}

const formatShortDate = (date: Date | string): string =>
  (date instanceof Date ? date : new Date(date)).toLocaleDateString(getActiveLocale(), {
    month: 'short',
    day: 'numeric'
  })

const RemoveButton = ({
  onClick,
  label
}: {
  onClick: () => void
  label: string
}): React.JSX.Element => {
  const { t } = useT('notes')
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${t('phaseF.componentsFolderViewFilterRow.removeFilter')}: ${label}`}
      className="flex items-center justify-center shrink-0 rounded-[3px] size-4 hover:opacity-70 transition-opacity"
    >
      <X size={10} className="text-text-tertiary" />
    </button>
  )
}

const PillWrapper = ({
  children,
  className: cls
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element => (
  <div
    className={cn(
      'flex items-center rounded-[5px] pe-1 ps-2 gap-[5px] shrink-0 py-[3px]',
      'bg-[#5E6AD21A] border border-[#5E6AD233]',
      cls
    )}
  >
    {children}
  </div>
)

export const ActiveFiltersBar = ({
  filters,
  projects,
  noteIndex,
  onUpdateFilters,
  onClearAll,
  onEditRules,
  onSaveFilter,
  isSaved = false,
  className
}: ActiveFiltersBarProps): React.JSX.Element | null => {
  const { t: tPhaseF } = useT('tasks')
  const { t: tInbox } = useT('inbox')
  const pills = useMemo(() => {
    const result: React.ReactNode[] = []

    if (filters.expression) {
      result.push(
        <RuleSummaryPill
          key="rules"
          expression={filters.expression}
          projects={projects}
          noteIndex={noteIndex}
          onEdit={onEditRules}
          onClear={() => onUpdateFilters({ expression: null })}
        />
      )
    }

    if (filters.priorities.length > 0) {
      const values = filters.priorities.map((p) => priorityConfig[p]?.label ?? p).join(', ')
      result.push(
        <PillWrapper key="priority">
          <svg
            width="11"
            height="11"
            viewBox="0 0 11 11"
            fill="none"
            className="text-muted-foreground shrink-0"
          >
            <rect x="1" y="6" width="2" height="4" rx="0.4" fill="currentColor" />
            <rect x="4.5" y="4" width="2" height="6" rx="0.4" fill="currentColor" />
            <rect x="8" y="2" width="2" height="8" rx="0.4" fill="currentColor" />
          </svg>
          <span
            className={`text-[11px] text-text-secondary leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.priorityIs')}
          </span>
          <span
            className={`text-[11px] text-foreground font-medium leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {values}
          </span>
          <RemoveButton
            label={tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.priority')}
            onClick={() => onUpdateFilters({ priorities: [] })}
          />
        </PillWrapper>
      )
    }

    if (filters.tags.length > 0) {
      result.push(
        <PillWrapper key="tags">
          <svg
            width="11"
            height="11"
            viewBox="0 0 11 11"
            fill="none"
            className="text-muted-foreground shrink-0"
          >
            <path
              d="M1.25 1.25h3.75l5 5-3.75 3.75-5-5v-3.75z"
              stroke="currentColor"
              strokeWidth="0.9"
              strokeLinejoin="round"
            />
            <circle cx="3.5" cy="3.5" r="0.75" fill="currentColor" />
          </svg>
          <span
            className={`text-[11px] text-text-secondary leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.tagsIs')}
          </span>
          <span
            className={`text-[11px] text-foreground font-medium leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {filters.tags.join(', ')}
          </span>
          <RemoveButton
            label={tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.tags')}
            onClick={() => onUpdateFilters({ tags: [] })}
          />
        </PillWrapper>
      )
    }

    if (filters.statusIds.length > 0) {
      const statusNames = filters.statusIds.map((id) => {
        for (const project of projects) {
          const status = project.statuses.find((s) => s.id === id)
          if (status) return status.name
        }
        return id
      })
      result.push(
        <PillWrapper key="status">
          <svg
            width="11"
            height="11"
            viewBox="0 0 11 11"
            fill="none"
            className="text-muted-foreground shrink-0"
          >
            <circle cx="5.5" cy="5.5" r="4" stroke="currentColor" strokeWidth="1" />
          </svg>
          <span
            className={`text-[11px] text-text-secondary leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.statusIs')}
          </span>
          <span
            className={`text-[11px] text-foreground font-medium leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {statusNames.join(', ')}
          </span>
          <RemoveButton
            label={tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.status')}
            onClick={() => onUpdateFilters({ statusIds: [] })}
          />
        </PillWrapper>
      )
    }

    if (filters.projectIds.length > 0) {
      const projectEntries = filters.projectIds
        .map((id) => projects.find((p) => p.id === id))
        .filter((p): p is Project => p !== undefined)
      const names = projectEntries.map((p) => p.name).join(', ')
      const firstColor = projectEntries[0]?.color
      result.push(
        <PillWrapper key="project">
          {firstColor && (
            <div
              className="w-[7px] h-[7px] shrink-0 rounded-xs"
              style={{ backgroundColor: firstColor }}
            />
          )}
          <span
            className={`text-[11px] text-text-secondary leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.projectIs')}
          </span>
          <span
            className={`text-[11px] text-foreground font-medium leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {names || 'Unknown'}
          </span>
          <RemoveButton
            label={tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.project')}
            onClick={() => onUpdateFilters({ projectIds: [] })}
          />
        </PillWrapper>
      )
    }

    const folderPaths = filters.folderPaths ?? []
    const noteIds = filters.noteIds ?? []
    if (folderPaths.length > 0 || noteIds.length > 0) {
      const names = [
        ...folderPaths.map((path) => path.split('/').pop() ?? path),
        ...noteIds.map(
          (id) =>
            noteIndex?.get(id)?.title ??
            tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.unknownNote')
        )
      ]
      result.push(
        <PillWrapper key="location">
          <LocationIcon size={11} />
          <span
            className={`text-[11px] text-text-secondary leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.locationIs')}
          </span>
          <span
            title={[...folderPaths, ...names.slice(folderPaths.length)].join(', ')}
            className={`text-[11px] text-foreground font-medium leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {names.join(', ')}
          </span>
          <RemoveButton
            label={tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.location')}
            onClick={() => onUpdateFilters({ folderPaths: [], noteIds: [] })}
          />
        </PillWrapper>
      )
    }

    if (filters.dueDate.type !== 'any') {
      let label = dueDateFilterLabel(filters.dueDate.type)
      if (
        filters.dueDate.type === 'custom' &&
        filters.dueDate.customStart &&
        filters.dueDate.customEnd
      ) {
        label = `${formatShortDate(filters.dueDate.customStart)} – ${formatShortDate(filters.dueDate.customEnd)}`
      }
      result.push(
        <PillWrapper key="dueDate">
          <svg
            width="11"
            height="11"
            viewBox="0 0 11 11"
            fill="none"
            className="text-muted-foreground shrink-0"
          >
            <rect
              x="1"
              y="2"
              width="9"
              height="7.5"
              rx="1.2"
              stroke="currentColor"
              strokeWidth="0.9"
            />
            <path d="M1 4.5h9" stroke="currentColor" strokeWidth="0.9" />
          </svg>
          <span
            className={`text-[11px] text-text-secondary leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.due')}
          </span>
          <span
            className={`text-[11px] text-foreground font-medium leading-3.5 shrink-0 whitespace-nowrap`}
          >
            {label}
          </span>
          <RemoveButton
            label={tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.dueDate')}
            onClick={() =>
              onUpdateFilters({ dueDate: { type: 'any', customStart: null, customEnd: null } })
            }
          />
        </PillWrapper>
      )
    }

    if (filters.search) {
      result.push(
        <PillWrapper key="search">
          <svg
            width="11"
            height="11"
            viewBox="0 0 11 11"
            fill="none"
            className="text-muted-foreground shrink-0"
          >
            <circle cx="4.5" cy="4.5" r="3.5" stroke="currentColor" strokeWidth="0.9" />
            <path d="M7 7l2.5 2.5" stroke="currentColor" strokeWidth="0.9" strokeLinecap="round" />
          </svg>
          <span
            className={`text-[11px] text-foreground font-medium leading-3.5 shrink-0 whitespace-nowrap`}
          >
            "{filters.search}"
          </span>
          <RemoveButton
            label={tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.search')}
            onClick={() => onUpdateFilters({ search: '' })}
          />
        </PillWrapper>
      )
    }

    return result
  }, [
    filters.expression,
    onEditRules,
    filters.priorities,
    filters.tags,
    filters.statusIds,
    filters.projectIds,
    filters.folderPaths,
    filters.noteIds,
    noteIndex,
    filters.dueDate.type,
    filters.dueDate.customStart,
    filters.dueDate.customEnd,
    filters.search,
    tPhaseF,
    onUpdateFilters,
    projects
  ])

  if (pills.length === 0) return null

  return (
    <div
      className={cn(
        'flex items-center py-2 px-4 gap-2 flex-nowrap w-full',
        'bg-popover border-x border-b border-border rounded-b-lg',
        className
      )}
    >
      {pills}
      <div className="flex items-center gap-2.5 ms-auto shrink-0">
        {onSaveFilter && (
          <button
            type="button"
            onClick={onSaveFilter}
            aria-label={
              isSaved
                ? tInbox('sticky.saved')
                : tPhaseF('phaseF.componentsTasksFiltersSavedFiltersSection.saveFilter')
            }
            className="flex items-center gap-1 text-[11px] shrink-0 whitespace-nowrap text-text-secondary leading-3.5 hover:text-foreground transition-colors"
          >
            <Star size={11} className="shrink-0" fill={isSaved ? 'currentColor' : 'none'} />
            <span>
              {isSaved
                ? tInbox('sticky.saved')
                : tPhaseF('phaseF.componentsTasksFiltersSavedFiltersSection.save')}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={onClearAll}
          className="text-[11px] shrink-0 whitespace-nowrap text-destructive leading-3.5 hover:text-destructive/70 transition-colors"
        >
          {tPhaseF('phaseF.componentsTasksFiltersActiveFiltersBar.clearAll')}
        </button>
      </div>
    </div>
  )
}

export default ActiveFiltersBar
