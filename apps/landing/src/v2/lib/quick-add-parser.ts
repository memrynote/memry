import type { ParsedQuickTask, QuickAddSegment } from '../types'

const TOKEN_PATTERN =
  /(@(?:today|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)(?:\s+\d{1,2}(?::\d{2})?\s?(?:am|pm))?|@(?:[a-z]{3,9}\s+\d{1,2}|\d{1,2}(?::\d{2})?\s?(?:am|pm))|!(?:urgent|high|medium|med|low)|(?<=\s|^)\+[A-Za-z][A-Za-z0-9_-]*|(?<=\s|^)#[A-Za-z][A-Za-z0-9_-]*|\[\[[^\]]+\]\]|\bevery\s+(?:day|weekday|week|month|year|\d+\s+(?:days|weeks|months))\b)/gi

const DAY_SHORT: Record<string, string> = {
  monday: 'Mon',
  mon: 'Mon',
  tuesday: 'Tue',
  tue: 'Tue',
  wednesday: 'Wed',
  wed: 'Wed',
  thursday: 'Thu',
  thu: 'Thu',
  friday: 'Fri',
  fri: 'Fri',
  saturday: 'Sat',
  sat: 'Sat',
  sunday: 'Sun',
  sun: 'Sun',
  today: 'Today',
  tomorrow: 'Tomorrow',
  yesterday: 'Yesterday'
}

function formatDateToken(raw: string): string {
  const cleaned = raw.replace(/^@/, '').trim()
  const parts = cleaned.split(/\s+/)
  const first = parts[0]?.toLowerCase() ?? ''
  const day = DAY_SHORT[first] ?? capitalize(parts[0] ?? cleaned)
  const timePart = parts.slice(1).join(' ')
  if (!timePart) return day

  const timeMatch = timePart.match(/^(\d{1,2})(?::(\d{2}))?\s?(am|pm)$/i)
  if (!timeMatch) return `${day}, ${timePart}`

  const hours = timeMatch[1]
  const minutes = timeMatch[2] ?? '00'
  const meridiem = timeMatch[3]?.toUpperCase() ?? ''
  return `${day}, ${hours}:${minutes} ${meridiem}`
}

function formatPriorityToken(raw: string): string {
  const normalized = raw.replace(/^!/, '').toLowerCase()
  if (normalized === 'med') return 'Medium'
  return capitalize(normalized)
}

function formatRepeatToken(raw: string): string {
  const normalized = raw.toLowerCase().trim()
  if (normalized === 'every day') return 'Repeats daily'
  if (normalized === 'every week') return 'Repeats weekly'
  if (normalized === 'every month') return 'Repeats monthly'
  if (normalized === 'every year') return 'Repeats yearly'
  if (normalized === 'every weekday') return 'Repeats weekdays'
  return `Repeats ${normalized}`
}

function capitalize(value: string): string {
  if (!value) return value
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase()
}

function classifyMatch(raw: string): QuickAddSegment['kind'] {
  if (raw.startsWith('@')) return 'date'
  if (raw.startsWith('!')) return 'priority'
  if (raw.startsWith('+')) return 'project'
  if (raw.startsWith('#')) return 'tag'
  if (raw.startsWith('[[')) return 'link'
  return 'repeat'
}

export function parseQuickTask(input: string): ParsedQuickTask {
  const segments: QuickAddSegment[] = []
  const titleParts: string[] = []
  const tags: string[] = []

  let dateLabel: string | null = null
  let priorityLabel: string | null = null
  let projectLabel: string | null = null
  let repeatLabel: string | null = null
  let linkedNote: string | null = null

  let cursor = 0
  const matcher = new RegExp(TOKEN_PATTERN.source, TOKEN_PATTERN.flags)

  for (const match of input.matchAll(matcher)) {
    const start = match.index ?? 0
    const raw = match[0]
    if (start > cursor) {
      const textChunk = input.slice(cursor, start)
      segments.push({ kind: 'text', raw: textChunk })
      titleParts.push(textChunk)
    }

    const kind = classifyMatch(raw)
    segments.push({ kind, raw })

    switch (kind) {
      case 'date':
        dateLabel = formatDateToken(raw)
        break
      case 'priority':
        priorityLabel = formatPriorityToken(raw)
        break
      case 'project':
        projectLabel = raw.slice(1)
        break
      case 'tag':
        tags.push(raw)
        break
      case 'repeat':
        repeatLabel = formatRepeatToken(raw)
        break
      case 'link':
        linkedNote = raw.slice(2, -2).trim()
        break
      case 'text':
        break
    }

    cursor = start + raw.length
  }

  if (cursor < input.length) {
    const trailing = input.slice(cursor)
    segments.push({ kind: 'text', raw: trailing })
    titleParts.push(trailing)
  }

  const title = titleParts.join(' ').replace(/\s+/g, ' ').trim()

  return {
    segments,
    title,
    dateLabel,
    priorityLabel,
    projectLabel,
    tags,
    repeatLabel,
    linkedNote
  }
}
