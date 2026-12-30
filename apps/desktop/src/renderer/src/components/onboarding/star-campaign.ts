import { trackTelemetry } from '@/lib/telemetry'
import { STAR_PROMPT_KEY } from './star-prompt'

const DAY = 86400000
const PREFIX = 'memry:star:'
export const IMPORT_SUCCESS = 'memry:star:import'
export const STAR_LINK = 'memry:star:link'
type Milestone = 'import' | 'sync' | 'notes' | 'active' | 'week'
export type Prompt = { source: string; attempt: number }

export function trackStar(
  source: string,
  action: 'shown' | 'clicked' | 'later' | 'dismissed' | 'reported' | 'already'
) {
  void trackTelemetry('github_star', { surface: 'app', source: 'desktop_' + source, action })
}

export function followStarLink(source: string) {
  trackStar(source, 'clicked')
  localStorage.setItem(STAR_PROMPT_KEY, 'done')
  window.dispatchEvent(new Event(STAR_LINK))
}

export function eligiblePrompt(activity: 'visit' | 'note' | 'import' | 'sync'): Prompt | null {
  if (localStorage.getItem(STAR_PROMPT_KEY) === 'done') return null
  const now = Date.now()
  const count = (key: string) => Number(localStorage.getItem(PREFIX + key))
  const save = (key: string, n: number) => localStorage.setItem(PREFIX + key, String(n))
  const attempt = count('later') + 1
  if (attempt > 3 || now < count('due')) return null
  if (attempt > 1) return { source: 'reminder_' + attempt, attempt }
  if (
    activity === 'visit' &&
    localStorage.getItem(PREFIX + 'date') !== new Date(now).toDateString()
  ) {
    localStorage.setItem(PREFIX + 'date', new Date(now).toDateString())
    save('days', count('days') + 1)
    if (!count('first')) save('first', now)
  }
  if (activity === 'note') save('notes', count('notes') + 1)
  let source: Milestone | undefined
  if (activity === 'import' || activity === 'sync') source = activity
  else if (count('notes') >= 10) source = 'notes'
  else if (count('first') && now - count('first') >= 7 * DAY) source = 'week'
  else if (count('days') >= 3) source = 'active'
  const saved = localStorage.getItem(PREFIX + 'source') ?? source
  if (saved) localStorage.setItem(PREFIX + 'source', saved)
  return saved && ['import', 'sync', 'notes', 'week', 'active'].includes(saved)
    ? { source: saved, attempt }
    : null
}

export function deferPrompt(attempt: number) {
  localStorage.setItem(PREFIX + 'later', String(attempt))
  localStorage.setItem(PREFIX + 'due', String(Date.now() + (attempt === 1 ? 7 : 30) * DAY))
}
