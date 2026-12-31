import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { foldTag } from '@memry/shared/tag-fold'
import { useT } from '@memry/i18n/renderer'
import { toast } from 'sonner'
import { ChevronDown } from '@/lib/icons'
import { useNoteTagsQuery } from '@/hooks/use-notes-query'
import { useTasksOptional } from '@/contexts/tasks'
import { calendarService, type CalendarProjectionItem } from '@/services/calendar-service'
import { Button } from '@/components/ui/button'
import { toggleChoice, useActiveCalendarScope } from './calendar-scope'

interface TagPickerProps {
  values: string[]
  available?: string[]
  onChange: (tags: string[]) => void
  disabled?: boolean
}

export function CalendarTagPicker(props: TagPickerProps) {
  const { values, disabled } = props
  const { t } = useT('calendar')
  const [open, setOpen] = useState(false)
  return (
    <div className="min-w-0 flex-1 text-sm">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        className="flex min-h-7 w-full items-center gap-2 text-start"
        onClick={() => setOpen(!open)}
      >
        {t('scope.tags')}
        <span className="ms-auto truncate text-xs text-tint">
          {values.map((v) => '#' + v).join(' ') || (props.available ? t('scope.any') : null)}
        </span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
      {open && <TagChoices {...props} close={() => setOpen(false)} />}
    </div>
  )
}

function TagChoices({
  values,
  available,
  onChange,
  disabled,
  close
}: TagPickerProps & { close: () => void }) {
  const { t } = useT('calendar')
  const [query, setQuery] = useState('')
  const { tags } = useNoteTagsQuery()
  const tasks = useTasksOptional()
  const scope = useActiveCalendarScope()
  const search = query.trim().replace(/^#+/, '').trim()
  const choices = new Map<string, string>()
  for (const tag of [
    ...values,
    ...(available ?? scope?.items.flatMap((i) => i.tags ?? []) ?? []),
    ...tags.map((entry) => entry.tag),
    ...(tasks?.tasks.flatMap((task) => task.tags) ?? []),
    search
  ]) {
    if (tag && !choices.has(foldTag(tag))) choices.set(foldTag(tag), tag)
  }
  const shown = [...choices.values()].filter((tag) => foldTag(tag).includes(foldTag(search)))
  const toggle = (tag: string) => {
    onChange(toggleChoice(values, tag))
    setQuery('')
  }
  return (
    <div className="space-y-1 py-1">
      <input
        className="h-8 w-full rounded-md border bg-background px-2 text-sm"
        aria-label={t('scope.find')}
        placeholder={t('scope.find')}
        value={query}
        maxLength={128}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (search) toggle(choices.get(foldTag(search)) ?? search)
          }
          if (e.key === 'Escape') close()
        }}
      />
      <div className="max-h-36 overflow-y-auto">
        {shown.map((tag) => (
          <label key={tag} className="flex h-8 items-center justify-between gap-2">
            <span className="truncate">#{tag}</span>
            <input
              type="checkbox"
              disabled={disabled}
              checked={values.includes(tag)}
              onChange={() => toggle(tag)}
            />
          </label>
        ))}
      </div>
      <Button size="sm" type="button" variant="ghost" onClick={() => close()}>
        {t('scope.done')}
      </Button>
    </div>
  )
}

export function ImportedEventTags({
  item,
  close
}: {
  item: CalendarProjectionItem
  close: () => void
}) {
  const { t } = useT('calendar')
  const client = useQueryClient()
  const [values, setValues] = useState(item.tags ?? [])
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await calendarService.setEventTags(item.sourceId, true, values)
      await client.invalidateQueries({ queryKey: ['calendar', 'range'] })
      close()
    } catch {
      toast.error(t('scope.tagsFailed'))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="space-y-2 px-3.5 py-2">
      <CalendarTagPicker values={values} onChange={setValues} disabled={saving} />
      <p className="text-xs text-muted-foreground">{t('scope.private')}</p>
      <Button type="button" size="sm" disabled={saving} onClick={() => void save()}>
        {t('scope.saveTags')}
      </Button>
    </div>
  )
}
