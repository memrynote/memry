import { useId, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { foldTag } from '@memry/shared/tag-fold'
import { useT } from '@memry/i18n/renderer'
import { toast } from 'sonner'
import { ChevronDown } from '@/lib/icons'
import { useNoteTagsQuery } from '@/hooks/use-notes-query'
import { useTasksOptional } from '@/contexts/tasks'
import { calendarService, type CalendarProjectionItem } from '@/services/calendar-service'
import { TagChip } from '@/components/note/tags-row/TagChip'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { EVENT_FIELD_TRIGGER_CLASS } from './calendar-card'
import { toggleChoice, useActiveCalendarScope } from './calendar-scope'

interface TagPickerProps {
  values: string[]
  available?: string[]
  onChange: (tags: string[]) => void
  disabled?: boolean
}

function useTagDefinitions() {
  const { tags } = useNoteTagsQuery()
  return useMemo(() => new Map(tags.map((tag) => [foldTag(tag.tag), tag])), [tags])
}

function CalendarTag({
  name,
  definitions
}: {
  name: string
  definitions: ReturnType<typeof useTagDefinitions>
}) {
  const tag = definitions.get(foldTag(name))
  return <TagChip inline tag={{ id: name, name, color: tag?.color ?? '', icon: tag?.icon }} />
}

function SelectedTags({ values }: { values: string[] }) {
  const definitions = useTagDefinitions()
  return (
    <span className="ms-auto flex min-w-0 items-center gap-1">
      {values.slice(0, 2).map((name) => (
        <CalendarTag key={name} name={name} definitions={definitions} />
      ))}
      {values.length > 2 && (
        <span className="shrink-0 text-xs text-muted-foreground">+{values.length - 2}</span>
      )}
    </span>
  )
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
        className={
          props.available
            ? 'flex min-h-7 w-full items-center gap-2 text-start'
            : EVENT_FIELD_TRIGGER_CLASS
        }
        onClick={() => setOpen(!open)}
      >
        <span
          className={
            values.length || props.available ? 'shrink-0' : 'shrink-0 text-muted-foreground'
          }
        >
          {t('scope.tags')}
        </span>
        {values.length > 0 ? (
          <SelectedTags values={values} />
        ) : (
          props.available && <span className="ms-auto text-xs text-tint">{t('scope.any')}</span>
        )}
        <ChevronDown className={open ? 'size-3 shrink-0 rotate-180' : 'size-3 shrink-0'} />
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
  const groupId = useId()
  const definitions = useTagDefinitions()
  const tasks = useTasksOptional()
  const scope = useActiveCalendarScope()
  const search = query.trim().replace(/^#+/, '').trim()
  const choices = new Map<string, string>()
  for (const tag of [
    ...values,
    ...(available ?? scope?.items.flatMap((i) => i.tags ?? []) ?? []),
    ...Array.from(definitions.values(), (entry) => entry.tag),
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
      <div className="max-h-32 overflow-y-auto overscroll-contain">
        {shown.map((tag, index) => (
          <label
            key={tag}
            htmlFor={`${groupId}-${index}`}
            className="flex h-8 cursor-pointer items-center justify-between gap-2 rounded-md pe-1 hover:bg-accent"
          >
            <CalendarTag name={tag} definitions={definitions} />
            <Checkbox
              id={`${groupId}-${index}`}
              aria-label={`#${tag}`}
              disabled={disabled}
              checked={values.includes(tag)}
              onCheckedChange={() => toggle(tag)}
            />
          </label>
        ))}
      </div>
      <Button size="sm" type="button" variant="ghost" className="ms-auto flex" onClick={close}>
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
