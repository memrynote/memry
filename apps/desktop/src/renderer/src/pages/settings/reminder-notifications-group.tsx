import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import {
  REMINDER_REPEAT_INTERVAL_OPTIONS,
  type ReminderRepeatIntervalMinutes
} from '@memry/contracts/settings-schemas'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useReminderPreferences } from '@/hooks/use-reminder-preferences'
import {
  ACCENT_SWITCH,
  COMPACT_SELECT,
  SettingsGroup,
  SettingRow
} from '@/components/settings/settings-primitives'

const REPEAT_OFF_VALUE = 'off'

export function ReminderNotificationsGroup(): React.JSX.Element {
  const { t } = useT('settings')
  const { settings, updateSettings } = useReminderPreferences()
  const [isSendingTest, setIsSendingTest] = useState(false)

  const handleToggleEnabled = useCallback(
    async (enabled: boolean) => {
      const ok = await updateSettings({ notificationsEnabled: enabled })
      if (!ok) toast.error(t('general.notifications.error'))
    },
    [t, updateSettings]
  )

  const handleRepeatChange = useCallback(
    async (value: string) => {
      const next: ReminderRepeatIntervalMinutes | null =
        value === REPEAT_OFF_VALUE
          ? null
          : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- SelectItem values are exclusively REMINDER_REPEAT_INTERVAL_OPTIONS stringified
            (Number(value) as ReminderRepeatIntervalMinutes)
      const ok = await updateSettings({ repeatIntervalMinutes: next })
      if (!ok) toast.error(t('general.notifications.error'))
    },
    [t, updateSettings]
  )

  const handleSendTest = useCallback(async () => {
    setIsSendingTest(true)
    try {
      const { supported } = await window.api.settings.sendTestReminderNotification()
      if (supported) {
        toast.success(t('general.notifications.test.sent'), {
          description: t('general.notifications.test.sentHint')
        })
      } else {
        toast.error(t('general.notifications.test.unsupported'))
      }
    } catch {
      toast.error(t('general.notifications.error'))
    } finally {
      setIsSendingTest(false)
    }
  }, [t])

  const repeatSelectValue =
    settings.repeatIntervalMinutes === null
      ? REPEAT_OFF_VALUE
      : String(settings.repeatIntervalMinutes)

  return (
    <SettingsGroup label={t('general.groups.notifications')}>
      <SettingRow
        label={t('general.notifications.enabled.label')}
        description={t('general.notifications.enabled.description')}
      >
        <Switch
          data-testid="reminder-notifications-toggle"
          checked={settings.notificationsEnabled}
          onCheckedChange={(checked) => void handleToggleEnabled(checked)}
          aria-label={t('general.notifications.enabled.label')}
          className={ACCENT_SWITCH}
        />
      </SettingRow>

      {settings.notificationsEnabled && (
        <SettingRow
          label={t('general.notifications.repeat.label')}
          description={t('general.notifications.repeat.description')}
        >
          <Select
            value={repeatSelectValue}
            onValueChange={(value) => void handleRepeatChange(value)}
          >
            <SelectTrigger
              data-testid="reminder-repeat-select"
              aria-label={t('general.notifications.repeat.label')}
              className={COMPACT_SELECT}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value={REPEAT_OFF_VALUE}>
                {t('general.notifications.repeat.options.off')}
              </SelectItem>
              {REMINDER_REPEAT_INTERVAL_OPTIONS.map((minutes) => (
                <SelectItem key={minutes} value={String(minutes)}>
                  {t(`general.notifications.repeat.options.${minutes}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      )}

      <SettingRow
        label={t('general.notifications.test.label')}
        description={t('general.notifications.test.description')}
      >
        <Button
          type="button"
          data-testid="reminder-notifications-test"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs/4 shadow-none"
          disabled={isSendingTest}
          onClick={() => void handleSendTest()}
        >
          {t('general.notifications.test.button')}
        </Button>
      </SettingRow>
    </SettingsGroup>
  )
}
