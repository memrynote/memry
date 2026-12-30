import { useEffect, useRef, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Github, Star, X } from '@/lib/icons'
import { onNoteCreated } from '@/services/notes-service'
import { onSyncedRecords } from '@/services/sync-service'
import { STAR_PROMPT_KEY } from './star-prompt'
import {
  deferPrompt,
  eligiblePrompt,
  IMPORT_SUCCESS,
  STAR_LINK,
  trackStar,
  type Prompt
} from './star-campaign'

const MEMRY_REPOSITORY_URL = 'https://github.com/memrynote/memry'

export function GithubStarCard(): React.JSX.Element | null {
  const { t } = useT('common')
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [clicked, setClicked] = useState(false)
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (localStorage.getItem(STAR_PROMPT_KEY) === 'done') return undefined
    const hide = () => setPrompt(null)
    window.addEventListener(STAR_LINK, hide)
    if (prompt) return () => window.removeEventListener(STAR_LINK, hide)
    const visit = () => setPrompt(eligiblePrompt('visit'))
    const imported = () => setPrompt(eligiblePrompt('import'))
    visit()
    const notes = onNoteCreated(({ source }) => {
      if (source === 'internal') setPrompt(eligiblePrompt('note'))
    })
    const sync = onSyncedRecords('all', (items) => {
      if (items.length) setPrompt(eligiblePrompt('sync'))
    })
    window.addEventListener('focus', visit)
    window.addEventListener(IMPORT_SUCCESS, imported)
    return () => {
      notes()
      sync()
      window.removeEventListener('focus', visit)
      window.removeEventListener(IMPORT_SUCCESS, imported)
      window.removeEventListener(STAR_LINK, hide)
    }
  }, [prompt])
  useEffect(() => {
    if (!prompt || clicked || !card.current || !window.IntersectionObserver) return undefined
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect()
        trackStar(prompt.source, 'shown')
      }
    })
    observer.observe(card.current)
    return () => observer.disconnect()
  }, [prompt, clicked])

  if (!prompt) return null
  function answer(current: Prompt, action: 'later' | 'dismissed' | 'reported' | 'already') {
    trackStar(current.source, action)
    if (action === 'later') deferPrompt(current.attempt)
    else localStorage.setItem(STAR_PROMPT_KEY, 'done')
    setPrompt(null)
  }
  return (
    <section
      ref={card}
      aria-label={t('sidebarStar.title')}
      className="mb-2 rounded-[10px] border border-sidebar-border bg-background p-3 text-xs text-text-secondary group-data-[collapsible=icon]:hidden"
    >
      <div className="flex items-center gap-2 text-foreground">
        <Github aria-hidden="true" className="size-4 shrink-0" />
        <strong className="flex-1">{t('sidebarStar.title')}</strong>
        <button
          type="button"
          aria-label={t('sidebarStar.never')}
          onClick={() => (clicked ? setPrompt(null) : answer(prompt, 'dismissed'))}
          className="p-1"
        >
          <X className="size-4" />
        </button>
      </div>
      <p className="my-2 leading-4">{t('sidebarStar.body')}</p>
      <div className="flex flex-wrap items-center gap-2">
        {!clicked && (
          <a
            href={MEMRY_REPOSITORY_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              trackStar(prompt.source, 'clicked')
              localStorage.setItem(STAR_PROMPT_KEY, 'done')
              setClicked(true)
            }}
            className="flex items-center gap-1 rounded-md bg-foreground px-2 py-1.5 text-background"
          >
            <Star className="size-3.5" />
            {t('sidebarStar.star')}
          </a>
        )}
        {!clicked && prompt.attempt < 3 && (
          <button type="button" onClick={() => answer(prompt, 'later')}>
            {t('sidebarStar.later')}
          </button>
        )}
        <button
          type="button"
          className="underline underline-offset-2"
          onClick={() => answer(prompt, clicked ? 'reported' : 'already')}
        >
          {t('sidebarStar.already')}
        </button>
        {!clicked && (
          <button type="button" onClick={() => answer(prompt, 'dismissed')}>
            {t('sidebarStar.never')}
          </button>
        )}
      </div>
    </section>
  )
}
