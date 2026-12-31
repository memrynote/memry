import { useState, type ReactNode } from 'react'
import { useT } from '@memry/i18n/renderer'
import { useTasksOptional } from '@/contexts/tasks'
import { Bookmark, Check, ChevronDown, Folder, Tag, Trash2 } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { allItems, toggleChoice, useActiveCalendarScope, type Scope } from './calendar-scope'
import { CalendarTagPicker } from './calendar-tag-picker'

export function ListFilter() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M3 6h18M6 12h12M9 18h6" />
    </svg>
  )
}

export function CalendarViewPicker({ edit }: { edit: (name?: string) => void }) {
  const api = useActiveCalendarScope()
  const { t } = useT('calendar')
  const projects = useTasksOptional()?.projects
  const [open, setOpen] = useState(false)
  const [manage, setManage] = useState(false)
  const [deleting, setDeleting] = useState('')
  if (!api) return null
  const { saved, label, apply, active, write } = api
  const select = (next: Scope) => {
    apply(next)
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        setManage(false)
        setDeleting('')
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className="h-8 max-w-40 shrink-0 gap-1 rounded-md bg-muted px-2 text-sm data-[filtered=true]:bg-tint/10 data-[filtered=true]:text-tint"
          data-filtered={!api.isAll}
          aria-label={t('scope.views')}
        >
          <Bookmark className="size-4" />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-[75vh] w-80 overflow-y-auto rounded-xl p-2 text-sm"
      >
        <div className="flex items-center justify-between p-2 font-medium">
          {t('scope.views')}
          <button type="button" className="text-tint" onClick={() => setManage(!manage)}>
            {t(manage ? 'scope.done' : 'scope.manage')}
          </button>
        </div>
        <button
          type="button"
          className="flex w-full items-center justify-between rounded-md p-2 text-start hover:bg-muted"
          onClick={() => select(allItems)}
        >
          {t('scope.all')}
          {api.isAll && <Check className="size-4" />}
        </button>
        {saved.map((view) => (
          <div key={view.name} className="flex items-center rounded-md">
            <button
              type="button"
              aria-pressed={active === view}
              className="min-w-0 flex-1 rounded-md p-2 text-start hover:bg-muted aria-pressed:bg-tint/10"
              onClick={() => {
                if (manage) {
                  apply(view)
                  setOpen(false)
                  edit(view.name)
                } else select(view)
              }}
            >
              <div className="truncate font-medium">{view.name}</div>
              <div className="truncate text-xs text-muted-foreground">
                {[
                  ...view.projects.map(
                    (id) => projects?.find((p) => p.id === id)?.name ?? t('scope.missing')
                  ),
                  ...view.tags.map((tag) => '#' + tag)
                ].join(' · ')}
              </div>
            </button>
            {manage && (
              <Button
                variant="ghost"
                aria-label={t('scope.delete') + ' ' + view.name}
                onClick={() => {
                  if (deleting !== view.name) {
                    setDeleting(view.name)
                    return
                  }
                  if (write(saved.filter((other) => other !== view)) && active === view)
                    apply(allItems)
                }}
              >
                {deleting === view.name ? t('scope.delete') : <Trash2 className="size-4" />}
              </Button>
            )}
          </div>
        ))}
        <div className="mt-2 grid border-t pt-2">
          {active && (
            <Button
              variant="ghost"
              className="justify-start"
              onClick={() => {
                setOpen(false)
                edit(active.name)
              }}
            >
              {t('scope.edit')}
            </Button>
          )}
          <Button
            variant="ghost"
            className="justify-start text-tint"
            onClick={() => {
              setOpen(false)
              edit('')
            }}
          >
            {t('scope.new')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function CalendarFilters({
  children,
  initialName,
  close
}: {
  children: ReactNode
  initialName?: string
  close: () => void
}) {
  const api = useActiveCalendarScope()
  const projects = useTasksOptional()?.projects ?? []
  const { t } = useT('calendar')
  const [original] = useState(api?.scope)
  const [name, setName] = useState(initialName)
  if (!api) return children
  const { scope, filtered, apply, items, saved, write } = api
  const duplicate = saved.some(
    (view) => view.name !== initialName && view.name.toLowerCase() === name?.trim().toLowerCase()
  )
  function save() {
    if (name !== undefined) {
      const next = { ...scope, name: name.trim() }
      if (
        !write(
          initialName ? saved.map((v) => (v.name === initialName ? next : v)) : [...saved, next]
        )
      )
        return
    }
    close()
  }
  return (
    <div className="space-y-4 text-sm">
      <header className="flex items-center justify-between">
        <h2 className="font-semibold">
          {t(name === undefined ? 'scope.filters' : initialName ? 'scope.edit' : 'scope.new')}
        </h2>
        <button type="button" className="text-tint" onClick={() => apply(allItems)}>
          {t('scope.reset')}
        </button>
      </header>
      {name !== undefined && (
        <label className="block">
          {t('scope.name')}
          <input
            className="mt-1 h-9 w-full rounded-md border px-2"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {duplicate && (
            <span role="alert" className="text-destructive">
              {t('scope.duplicate')}
            </span>
          )}
        </label>
      )}
      <div>
        <div className="pb-1 text-xs text-muted-foreground">{t('scope.match')}</div>
        <details className="border-b">
          <summary className="flex cursor-pointer items-center gap-2 py-2">
            <Folder className="size-4" />
            {t('scope.projects')}
            <span className="ms-auto max-w-44 truncate text-tint">
              {scope.projects
                .map((id) => projects.find((p) => p.id === id)?.name ?? t('scope.missing'))
                .join(', ') || t('scope.any')}
            </span>
            <ChevronDown className="size-3" />
          </summary>
          <div className="max-h-40 overflow-y-auto">
            {projects.map((p) => (
              <label key={p.id} className="flex items-center justify-between py-1.5">
                {p.name}
                <input
                  type="checkbox"
                  checked={scope.projects.includes(p.id)}
                  onChange={() => apply({ ...scope, projects: toggleChoice(scope.projects, p.id) })}
                />
              </label>
            ))}
            {!projects.length && t('scope.noProjects')}
          </div>
        </details>
        <div className="flex items-start gap-2 py-2">
          <Tag className="mt-1.5 size-4" />
          <CalendarTagPicker
            values={scope.tags}
            available={items.flatMap((item) => item.tags ?? [])}
            onChange={(tags) => apply({ ...scope, tags })}
          />
        </div>
      </div>
      {children}
      <div className="rounded-lg bg-muted/60 p-3 text-xs">
        <strong>{t('scope.matches', { count: filtered.length })}</strong>
        {filtered.slice(0, 2).map((item) => (
          <p key={item.projectionId} className="mt-1 truncate">
            {item.title} · {new Date(item.startAt).toLocaleDateString()}
          </p>
        ))}
      </div>
      {name === undefined && (
        <button type="button" className="text-tint" onClick={() => setName('')}>
          {t('scope.copy')}
        </button>
      )}
      <footer className="flex justify-end gap-2 border-t pt-3">
        <Button
          variant="ghost"
          onClick={() => {
            if (original) apply(original)
            close()
          }}
        >
          {t('scope.cancel')}
        </Button>
        <Button disabled={name !== undefined && (!name.trim() || duplicate)} onClick={save}>
          {t(name === undefined ? 'scope.apply' : 'scope.save')}
        </Button>
      </footer>
    </div>
  )
}

export function CalendarNoMatches({ edit }: { edit: () => void }) {
  const api = useActiveCalendarScope()
  const { t } = useT('calendar')
  if (!api || api.isAll) return null
  return (
    <div className="absolute inset-x-0 top-24 z-20 mx-auto w-fit max-w-full rounded-xl border bg-popover p-4 shadow-sm">
      <h3 className="text-sm font-semibold">{t('scope.none')}</h3>
      <p className="my-2 text-xs text-muted-foreground">{t('scope.hint', { name: api.label })}</p>
      <Button size="sm" onClick={edit}>
        {t('scope.change')}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => api.apply(allItems)}>
        {t('scope.show')}
      </Button>
    </div>
  )
}
