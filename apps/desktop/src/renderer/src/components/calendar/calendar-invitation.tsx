import { useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { CalendarProviderDescriptor } from '@memry/contracts/calendar-api'
import { useT } from '@memry/i18n/renderer'
import { CaldavConnectForm } from '@/components/settings/caldav-connect-form'
import { IcsCalendarSubscriptions } from '@/components/settings/ics-calendar-subscriptions'
import { MacosCalendarConnect } from '@/components/settings/macos-calendar-provider-panel'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { CalendarDays, ChevronRight, Link2, Server, X } from '@/lib/icons'
import { createLogger } from '@/lib/logger'
import { cn } from '@/lib/utils'
import { calendarService } from '@/services/calendar-service'
import { GoogleCalendarConnectDialog, GoogleIcon } from './google-calendar-connect-dialog'

const dismissalKey = 'calendar-invitation-dismissed'
const log = createLogger('CalendarInvitation')
let memoryOnlyDismissal = false

function subscribe(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(dismissalKey, listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener(dismissalKey, listener)
  }
}

function dismissed() {
  try {
    return memoryOnlyDismissal || localStorage.getItem(dismissalKey) === '1'
  } catch (error) {
    log.warn('Cannot read calendar invitation preference', { error })
    return memoryOnlyDismissal
  }
}

function dismiss() {
  try {
    localStorage.setItem(dismissalKey, '1')
  } catch (error) {
    memoryOnlyDismissal = true
    log.warn('Calendar invitation dismissed for this session only', { error })
  }
  window.dispatchEvent(new Event(dismissalKey))
}

export function CalendarInvitation({ compact = false }: { compact?: boolean }) {
  const hidden = useSyncExternalStore(subscribe, dismissed)
  return hidden ? null : <ProviderChoices compact={compact} />
}

function ProviderChoices({ compact }: { compact: boolean }) {
  const { t } = useT('calendar')
  const client = useQueryClient()
  const [selected, setSelected] = useState<CalendarProviderDescriptor | null>(null)
  const { data: sources } = useQuery({
    queryKey: ['calendar', 'sources'],
    queryFn: () => calendarService.listSources({})
  })
  // The source list includes accounts, even before their first calendar arrives.
  const empty = sources?.sources.length === 0
  const { data } = useQuery({
    queryKey: ['calendar', 'providers'],
    queryFn: () => calendarService.listProviders(),
    enabled: empty,
    staleTime: Infinity
  })
  const providers = data?.providers ?? []
  if (!empty || !providers.length) return null

  const choices = new Map([
    [
      'apple-eventkit',
      {
        name: t('invitation.apple'),
        hint: t('invitation.appleHint'),
        icon: <CalendarDays className="size-5 text-red-500" />
      }
    ],
    ['google', { name: 'Google Calendar', hint: t('invitation.googleHint'), icon: <GoogleIcon /> }],
    [
      'caldav',
      {
        name: 'CalDAV',
        hint: t('invitation.caldavHint'),
        icon: <Server className="size-5 text-violet-500" />
      }
    ],
    [
      'ics',
      {
        name: t('invitation.ics'),
        hint: t('invitation.icsHint'),
        icon: <Link2 className="size-5 text-emerald-600" />
      }
    ]
  ])

  const connected = async () => {
    setSelected(null)
    await Promise.all([
      client.invalidateQueries({ queryKey: ['calendar', selected?.id] }),
      client.invalidateQueries({ queryKey: ['calendar', 'sources'] }),
      client.invalidateQueries({ queryKey: ['calendar', 'range'] })
    ])
  }

  return (
    <section
      data-testid="calendar-invitation"
      className={cn(
        'text-foreground',
        compact
          ? 'mb-4 rounded-xl bg-muted/60 p-4'
          : 'absolute start-1/2 top-[53%] z-40 max-h-[calc(100%-6rem)] w-[min(430px,94%)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border bg-popover px-7 py-5 text-center shadow-lg rtl:translate-x-1/2'
      )}
    >
      {!compact && <CalendarArtwork />}
      <div className="flex items-center justify-between gap-2">
        <h2
          className={
            compact ? 'text-sm font-semibold' : 'w-full font-serif text-2xl tracking-tight'
          }
        >
          {compact ? t('invitation.compactTitle') : t('invitation.title')}
        </h2>
        {compact && (
          <button
            type="button"
            onClick={dismiss}
            aria-label={t('connect-prompt.dismiss')}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-surface-active"
          >
            <X className="size-4" />
          </button>
        )}
      </div>
      <p className={cn('mt-1 text-muted-foreground', compact ? 'mb-2 text-xs' : 'mb-5 text-sm')}>
        {compact ? t('invitation.compactSubtitle') : t('invitation.subtitle')}
      </p>
      <div className={cn('flex flex-col', !compact && 'gap-2')}>
        {Array.from(choices, ([id, choice]) => {
          const provider = providers.find((p) => p.id === id)
          if (!provider) return null
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSelected(provider)}
              className={cn(
                'flex items-center gap-3 rounded-lg text-start hover:bg-surface-active focus-visible:ring-2 focus-visible:ring-ring',
                compact ? 'min-h-11' : 'border border-border px-4 py-2.5'
              )}
            >
              <span className="grid size-6 shrink-0 place-items-center">{choice.icon}</span>
              <span className="flex flex-1 flex-col gap-0.5 text-sm font-medium">
                {choice.name}
                {!compact && (
                  <span className="text-xs font-normal text-muted-foreground">{choice.hint}</span>
                )}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
            </button>
          )
        })}
      </div>
      {!compact && (
        <button
          type="button"
          onClick={dismiss}
          className="mt-3 rounded-md px-4 py-2 text-sm text-muted-foreground hover:bg-surface-active hover:text-foreground"
        >
          {t('invitation.dismiss')}
        </button>
      )}
      {selected &&
        (selected.id === 'google' ? (
          <GoogleCalendarConnectDialog open onOpenChange={() => setSelected(null)} />
        ) : (
          <Dialog open onOpenChange={() => setSelected(null)}>
            <DialogContent className="max-h-[85vh] overflow-y-auto" aria-describedby={undefined}>
              <DialogTitle>{choices.get(selected.id)?.name}</DialogTitle>
              {selected.id === 'apple-eventkit' && <MacosCalendarConnect onConnected={connected} />}
              {selected.id === 'caldav' && (
                <CaldavConnectForm provider={selected} onConnected={connected} />
              )}
              {selected.id === 'ics' && <IcsCalendarSubscriptions initiallyOpen />}
            </DialogContent>
          </Dialog>
        ))}
    </section>
  )
}

function CalendarArtwork() {
  return (
    <svg aria-hidden="true" viewBox="0 0 180 90" fill="none" className="mx-auto mb-2 h-20">
      <g transform="rotate(-11 78 44)">
        <rect x="45" y="10" width="67" height="67" rx="8" fill="#FFF4DF" stroke="#E8CBA0" />
        <path
          d="M57 27h30M57 36h42M57 45h22M57 54h32"
          stroke="#BE925D"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </g>
      <g transform="rotate(7 107 51)" strokeLinecap="round">
        <rect x="73" y="23" width="61" height="56" rx="9" fill="white" stroke="#D7D4CD" />
        <path d="M73 32q0-9 9-9h43q9 0 9 9v6H73z" fill="#FC8339" />
        <path d="M87 18v10m32-10v10" stroke="#534537" strokeWidth="4" />
        <path d="M83 49h40" stroke="#C6D7F5" strokeWidth="7" />
        <path d="M83 61h24" stroke="#C3E2CD" strokeWidth="7" />
      </g>
      <path
        d="M142 21l7-7m-5 15 12-1M32 49l-9-4m10 11-6 3"
        stroke="#CC7236"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  )
}
