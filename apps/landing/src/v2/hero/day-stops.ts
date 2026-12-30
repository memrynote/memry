import type { DemoSceneId } from '../types.ts'
import { NIGHTFALL } from './day-light.ts'

/** One app view, in both themes. */
export interface DayView {
  readonly label: string
  readonly alt: string
  readonly lightSrc: string
  readonly darkSrc: string
}

/** What people open, and when. The hour is where the light stops when the name is chosen. */
export interface DayStop {
  readonly id: DemoSceneId
  readonly hour: number
  readonly view: DayView
  /** The same moment on the iPhone in front, in the framing that has one. */
  readonly phone?: DayView
}

/** Seconds the sun takes: a whole morning on arrival, quicker to a chosen name, none on a drag. */
export const PACE = { arrive: 3.8, name: 2.2, drag: 0 }

function deskView(id: DemoSceneId, label: string, alt: string): DayView {
  return {
    label,
    alt,
    lightSrc: `/hero-v2/light/${id}.webp`,
    darkSrc: `/hero-v2/dark/${id}.webp`
  }
}

function phoneView(file: string, label: string, alt: string): DayView {
  return {
    label,
    alt,
    lightSrc: `/hero-v2/iphone/light/${file}.webp`,
    darkSrc: `/hero-v2/iphone/dark/${file}.webp`
  }
}

const DESK = {
  journal: deskView(
    'journal',
    'Journal',
    'MemryNote Daily Journal with wiki-links, embedded 30-day sleep chart, and right day panel calendar'
  ),
  inbox: deskView(
    'inbox',
    'Inbox',
    'MemryNote Inbox with voice memos, links, images, PDFs, and an open audio waveform player with local transcription'
  ),
  calendar: deskView(
    'calendar',
    'Calendar',
    'MemryNote Calendar week view combining multi-day events, daytime schedule blocks, and due tasks'
  ),
  tasks: deskView(
    'tasks',
    'Tasks',
    'MemryNote Tasks view organized by overdue, today, and upcoming with an open task drawer and sub-issues'
  ),
  notes: deskView(
    'notes',
    'Notes',
    'MemryNote Notes editor showing a cover photo, tags, wiki-links, callout, and itinerary table in Markdown'
  ),
  canvas: deskView(
    'canvas',
    'Canvas',
    'MemryNote spatial Canvas whiteboard combining photos, live note and task cards, calendar events, and connectors'
  ),
  agent: deskView(
    'agent',
    'Agent',
    'MemryNote Agent running vault MCP tools and proposing an inline note diff awaiting approval'
  )
}

const PHONE = {
  journal: phoneView(
    'journal',
    'Journal',
    'MemryNote on iPhone with the journal page for December 23'
  ),
  inbox: phoneView(
    'inbox',
    'Inbox',
    'MemryNote on iPhone with voice memos, links and clips in the inbox'
  ),
  // The file is named for the Home tab it was captured from; the screen is the calendar.
  calendar: phoneView(
    'home',
    'Calendar',
    'MemryNote on iPhone with the December calendar and the agenda for the day'
  ),
  tasks: phoneView(
    'tasks',
    'Tasks',
    'MemryNote on iPhone with overdue and today tasks, priorities and subtasks'
  ),
  notes: phoneView(
    'notes',
    'Notes',
    'MemryNote on iPhone with Lisbon Notes, its cover photo, tags and properties'
  )
}

/** Canvas and Agent are desktop only. Both work on Lisbon Notes, so the phone has that note open. */
export const DESK_DAY: readonly DayStop[] = [
  { id: 'journal', hour: 7.5, view: DESK.journal, phone: PHONE.journal },
  { id: 'inbox', hour: 9.65, view: DESK.inbox, phone: PHONE.inbox },
  { id: 'calendar', hour: 11.8, view: DESK.calendar, phone: PHONE.calendar },
  { id: 'tasks', hour: 13.95, view: DESK.tasks, phone: PHONE.tasks },
  { id: 'notes', hour: 16.1, view: DESK.notes, phone: PHONE.notes },
  { id: 'canvas', hour: 18.25, view: DESK.canvas, phone: PHONE.notes },
  { id: 'agent', hour: 20.4, view: DESK.agent, phone: PHONE.notes }
]

/** The day for someone holding a phone: only what the phone app has. */
export const POCKET_DAY: readonly DayStop[] = [
  { id: 'journal', hour: 7.7, view: PHONE.journal },
  { id: 'inbox', hour: 10.9, view: PHONE.inbox },
  { id: 'calendar', hour: 14.1, view: PHONE.calendar },
  { id: 'tasks', hour: 17.2, view: PHONE.tasks },
  { id: 'notes', hour: 20.4, view: PHONE.notes }
]

export function stopAt(stops: readonly DayStop[], hour: number): DayStop {
  let index = 0
  for (let next = 1; next < stops.length; next += 1) {
    if (hour >= (stops[next - 1].hour + stops[next].hour) / 2) index = next
  }
  return stops[index]
}

export function isDark(hour: number): boolean {
  return hour > NIGHTFALL
}

export function shotOf(view: DayView, dark: boolean): string {
  return dark ? view.darkSrc : view.lightSrc
}
