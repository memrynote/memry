import { useCallback } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Switch } from '@/components/ui/switch'
import { useCalendarPreferences } from '@/hooks/use-calendar-preferences'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import {
  SettingsHeader,
  SettingsGroup,
  SettingRow,
  COMPACT_SELECT,
  ACCENT_SWITCH,
  SEGMENTED,
  SEGMENT_ITEM
} from '@/components/settings/settings-primitives'
import { CalendarProviderSections } from '@/components/settings/calendar-provider-sections'
import {
  CALENDAR_EVENT_REMINDER_PRESET_MINUTES,
  type CalendarSettings
} from '@memry/contracts/settings-schemas'

const NO_DEFAULT_REMINDER_VALUE = 'none'

const GLOBAL_CLICK_OPTIONS = [
  { value: 'journal', labelKey: 'calendar.options.openJournal' },
  { value: 'calendar', labelKey: 'calendar.options.openCalendar' }
] as const

const OVERRIDE_OPTIONS = [
  { value: 'inherit', labelKey: 'calendar.options.useGlobal' },
  { value: 'calendar', labelKey: 'calendar.options.openCalendar' },
  { value: 'journal', labelKey: 'calendar.options.openJournal' }
] as const

export function CalendarSettingsSection() {
  const { t } = useT('settings')
  const { settings, isLoading, updateSettings } = useCalendarPreferences()

  const handleGlobalChange = useCallback(
    async (value: string) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
      const next = value as CalendarSettings['dayCellClickBehavior']
      const success = await updateSettings({ dayCellClickBehavior: next })
      if (!success) toast.error(t('calendar.defaultBehavior.error'))
    },
    [t, updateSettings]
  )

  const handleOverrideChange = useCallback(
    async (value: string) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
      const next = value as CalendarSettings['calendarPageClickOverride']
      const success = await updateSettings({ calendarPageClickOverride: next })
      if (!success) toast.error(t('calendar.pageOverride.error'))
    },
    [t, updateSettings]
  )

  const handleWeekStartChange = useCallback(
    async (value: string) => {
      if (!value) return
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Radix onValueChange yields string; the rendered options are exactly this union
      const next = value as CalendarSettings['weekStartDay']
      const success = await updateSettings({ weekStartDay: next })
      if (!success) toast.error(t('calendar.weekStart.error'))
    },
    [t, updateSettings]
  )

  const handleShowNotesChange = useCallback(
    async (checked: boolean) => {
      const success = await updateSettings({ showNotesOnCalendar: checked })
      if (!success) toast.error(t('calendar.showNotesOnCalendar.error'))
    },
    [t, updateSettings]
  )

  const handleDefaultReminderChange = useCallback(
    async (value: string) => {
      const next = value === NO_DEFAULT_REMINDER_VALUE ? null : Number(value)
      const success = await updateSettings({ defaultEventReminderMinutes: next })
      if (!success) toast.error(t('calendar.notifications.defaultReminder.error'))
    },
    [t, updateSettings]
  )

  const handleNotifyExternalChange = useCallback(
    async (checked: boolean) => {
      const success = await updateSettings({ notifyExternalEvents: checked })
      if (!success) toast.error(t('calendar.notifications.notifyExternalEvents.error'))
    },
    [t, updateSettings]
  )

  if (isLoading) {
    return (
      <div className="flex flex-col">
        <SettingsHeader
          title={t('calendar.header.title')}
          subtitle={t('calendar.header.loading')}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col text-xs/4">
      <SettingsHeader title={t('calendar.header.title')} subtitle={t('calendar.header.subtitle')} />

      <SettingsGroup label={t('calendar.v2.groups.layout')}>
        <SettingRow
          label={t('calendar.weekStart.label')}
          description={t('calendar.weekStart.description')}
        >
          <ToggleGroup
            type="single"
            value={settings.weekStartDay}
            onValueChange={(...args) => void handleWeekStartChange(...args)}
            aria-label={t('calendar.weekStart.label')}
            className={SEGMENTED}
          >
            <ToggleGroupItem
              value="sunday"
              aria-label={t('calendar.weekStart.options.sunday')}
              className={SEGMENT_ITEM}
            >
              {t('calendar.weekStart.options.sunday')}
            </ToggleGroupItem>
            <ToggleGroupItem
              value="monday"
              aria-label={t('calendar.weekStart.options.monday')}
              className={SEGMENT_ITEM}
            >
              {t('calendar.weekStart.options.monday')}
            </ToggleGroupItem>
          </ToggleGroup>
        </SettingRow>

        <SettingRow
          label={t('calendar.defaultBehavior.label')}
          description={t('calendar.defaultBehavior.description')}
        >
          <Select
            value={settings.dayCellClickBehavior}
            onValueChange={(...args) => void handleGlobalChange(...args)}
          >
            <SelectTrigger className={COMPACT_SELECT}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {GLOBAL_CLICK_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          label={t('calendar.pageOverride.label')}
          description={t('calendar.pageOverride.description')}
        >
          <Select
            value={settings.calendarPageClickOverride}
            onValueChange={(...args) => void handleOverrideChange(...args)}
          >
            <SelectTrigger className={COMPACT_SELECT}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {OVERRIDE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          label={t('calendar.showNotesOnCalendar.label')}
          description={t('calendar.showNotesOnCalendar.description')}
        >
          <Switch
            checked={settings.showNotesOnCalendar}
            onCheckedChange={(...args) => void handleShowNotesChange(...args)}
            aria-label={t('calendar.showNotesOnCalendar.label')}
            className={ACCENT_SWITCH}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup label={t('calendar.notifications.group')}>
        <SettingRow
          label={t('calendar.notifications.defaultReminder.label')}
          description={t('calendar.notifications.defaultReminder.description')}
        >
          <Select
            value={
              typeof settings.defaultEventReminderMinutes === 'number' &&
              Number.isFinite(settings.defaultEventReminderMinutes)
                ? String(settings.defaultEventReminderMinutes)
                : NO_DEFAULT_REMINDER_VALUE
            }
            onValueChange={(value) => void handleDefaultReminderChange(value)}
          >
            <SelectTrigger
              data-testid="calendar-default-reminder-select"
              aria-label={t('calendar.notifications.defaultReminder.label')}
              className={COMPACT_SELECT}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value={NO_DEFAULT_REMINDER_VALUE}>
                {t('calendar.notifications.defaultReminder.options.none')}
              </SelectItem>
              {CALENDAR_EVENT_REMINDER_PRESET_MINUTES.map((minutes) => (
                <SelectItem key={minutes} value={String(minutes)}>
                  {t(`calendar.notifications.defaultReminder.options.${minutes}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          label={t('calendar.notifications.notifyExternalEvents.label')}
          description={t('calendar.notifications.notifyExternalEvents.description')}
        >
          <Switch
            data-testid="calendar-notify-external-toggle"
            checked={settings.notifyExternalEvents}
            onCheckedChange={(checked) => void handleNotifyExternalChange(checked)}
            aria-label={t('calendar.notifications.notifyExternalEvents.label')}
            className={ACCENT_SWITCH}
          />
        </SettingRow>
      </SettingsGroup>

      <CalendarProviderSections />
    </div>
  )
}

export default CalendarSettingsSection
