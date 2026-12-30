import { useEffect, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ArrowUpRight, Github, Star } from '@/lib/icons'
import { openLink } from '@/lib/external-link-guard'
import { createLogger } from '@/lib/logger'
import {
  desktopCatalog,
  parseCatalog,
  type ChangelogRelease
} from '../../../../../../../release-content/catalog.mts'
import published from '../../../../../../../release-content/published.json'
import draft from '../../../../../../../release-content/desktop.json'

const raw = 'https://raw.githubusercontent.com/memrynote/memry/main'
const cacheKey = 'memry:release-history:v1'
const readKey = 'memry:release-read'
const log = createLogger('WhatsNew')
const bundled = parseCatalog(published)

function mergeHistory(remote: readonly ChangelogRelease[]) {
  const byTag = new Map(bundled.map((row) => [row.tag, row]))
  for (const row of remote) byTag.set(row.tag, row)
  return [...byTag.values()].toSorted(
    (a, b) => b.date.localeCompare(a.date) || b.tag.localeCompare(a.tag, 'en', { numeric: true })
  )
}

function cachedHistory() {
  try {
    const saved = localStorage.getItem(cacheKey)
    if (saved) return mergeHistory(parseCatalog(JSON.parse(saved)))
  } catch (error) {
    log.warn('Unable to read cached release history', error)
  }
  return bundled
}

export function useReleaseHistory(installed: string) {
  const [entries, setEntries] = useState(cachedHistory)
  const [read, setRead] = useState(() => localStorage.getItem(readKey))
  const [open, setOpen] = useState(false)
  const [selected, select] = useState<string | null>(null)
  const rows = desktopCatalog(entries, draft, installed)
  const latest = rows[0]
  const current = rows.find((row) => row.tag === selected) ?? latest

  useEffect(() => {
    if (!open) return undefined
    const request = new AbortController()
    async function refresh() {
      try {
        const response = await fetch(raw + '/release-content/published.json', {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          signal: request.signal
        })
        if (!response.ok) throw new Error('Release history HTTP ' + response.status)
        const body = await response.text()
        if (body.length > 2000000) throw new Error('Release history exceeds cache limit')
        const remote = parseCatalog(JSON.parse(body))
        if (request.signal.aborted) return
        setEntries(mergeHistory(remote))
        localStorage.setItem(cacheKey, body)
      } catch (error) {
        if (!request.signal.aborted) log.warn('Keeping offline release history', error)
      }
    }
    void refresh()
    return () => request.abort()
  }, [open])

  function markRead() {
    if (read === latest.tag) return
    setRead(latest.tag)
    try {
      localStorage.setItem(readKey, latest.tag)
    } catch (error) {
      log.warn('Unable to save last read release', error)
    }
  }

  return {
    open,
    setOpen: (next: boolean) => {
      if (!next && current === latest) markRead()
      setOpen(next)
    },
    show: () => {
      select(null)
      markRead()
      setOpen(true)
    },
    select: (tag: string) => {
      if (current === latest || tag === latest.tag) markRead()
      select(tag)
    },
    rows,
    current,
    unread: !open && read !== latest.tag
  }
}

export function WhatsNew({
  history,
  installed,
  repo
}: {
  history: ReturnType<typeof useReleaseHistory>
  installed: string
  repo: string
}) {
  const { t } = useT('common')
  const { current, rows } = history
  const notes = current.platforms.find((p) => p.platform === 'desktop')
  const images = [...(current.heroMedia ? [current.heroMedia] : []), ...(notes?.media ?? [])]
  return (
    <Dialog open onOpenChange={history.setOpen}>
      <DialogContent
        aria-describedby={undefined}
        className="h-[min(80vh,640px)] w-[94vw] max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="border-b px-5 py-3 text-base">
          {t('sidebarHelp.whatsNew')}
        </DialogTitle>
        <div className="flex min-h-0 flex-col sm:flex-row">
          <nav
            aria-label={t('sidebarHelp.whatsNew')}
            className="flex shrink-0 gap-1 overflow-auto border-b bg-muted/30 p-2 sm:w-44 sm:flex-col sm:border-e sm:border-b-0"
          >
            {rows.map((row) => (
              <button
                key={row.tag}
                type="button"
                aria-current={row.tag === current.tag ? 'true' : undefined}
                onClick={() => history.select(row.tag)}
                className="shrink-0 rounded-md px-3 py-2 text-start text-sm hover:bg-muted aria-current:bg-accent aria-current:text-accent-foreground"
              >
                {row.version}
                {row.appVersion === installed && (
                  <span className="block text-xs text-muted-foreground">
                    {t('sidebarHelp.version', { version: installed })}
                  </span>
                )}
              </button>
            ))}
          </nav>
          <article
            key={current.tag}
            className="min-w-0 flex-1 overflow-auto p-5 text-sm"
            lang="en"
            dir="ltr"
          >
            <time className="text-xs text-muted-foreground" dateTime={current.date}>
              {current.displayDate}
              {current === rows[0] && ' · Latest'}
            </time>
            <h2 className="mt-1 mb-4 text-xl font-semibold">{current.title}</h2>
            {images.map((image) => (
              <img
                key={image.src}
                alt={image.alt}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={(event) => {
                  event.currentTarget.hidden = true
                }}
                className="mb-4 max-h-60 w-full rounded-lg object-contain"
                src={raw + '/apps/landing/public' + image.src}
              />
            ))}
            {notes?.groups.map((group) => (
              <section key={group.category} className="mb-5">
                <h3 className="mb-2 font-semibold capitalize">{group.category}</h3>
                <ul className="list-disc space-y-2 ps-5 marker:text-muted-foreground">
                  {group.items.map((item) => (
                    <li key={item.text}>
                      {item.lead && <strong className="font-medium">{item.lead} </strong>}
                      {item.text}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <button
              type="button"
              className="inline-flex items-center gap-1 text-muted-foreground hover:underline"
              onClick={() => openLink(current.githubUrl)}
            >
              <Github aria-hidden="true" className="size-4" />
              {t('update.detailsAction')} <ArrowUpRight aria-hidden="true" className="size-4" />
            </button>
          </article>
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-sm text-muted-foreground">{t('onboarding.starPrompt.body')}</span>
          <Button variant="outline" size="sm" onClick={() => openLink(repo)}>
            <Star aria-hidden="true" className="size-4 text-[var(--tint)]" />
            {t('sidebarHelp.starOnGithub')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
