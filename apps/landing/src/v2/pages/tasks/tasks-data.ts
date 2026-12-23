import type { V2FaqItem, V2WorksWithCard } from '@/v2/components/V2InnerPrimitives'

export interface QuickAddSyntaxItem {
  readonly token: string
  readonly meaning: string
}

export const QUICK_ADD_SYNTAX_LEFT: readonly QuickAddSyntaxItem[] = [
  { token: '@friday 7pm', meaning: 'Due date and time' },
  { token: '!high', meaning: 'Low, medium, high, urgent' },
  { token: '+project', meaning: 'Project' }
] as const

export const QUICK_ADD_SYNTAX_RIGHT: readonly QuickAddSyntaxItem[] = [
  { token: '#tag', meaning: 'Tags' },
  { token: '[[note]]', meaning: 'Linked note' },
  { token: 'every monday', meaning: 'Repeat' }
] as const

export interface QuickAddExample {
  readonly id: string
  readonly label: string
  readonly title: string
  readonly dateSyntax: string
  readonly prioritySyntax: string
  readonly projectSyntax: string
  readonly tagSyntax: string
  readonly noteSyntax: string
  readonly parsedDate: string
  readonly parsedPriority: string
  readonly parsedProject: string
  readonly parsedTag: string
  readonly parsedNote: string
}

export const QUICK_ADD_EXAMPLES: readonly QuickAddExample[] = [
  {
    id: 'table',
    label: 'Dinner',
    title: 'Book a table',
    dateSyntax: '@friday 7pm',
    prioritySyntax: '!high',
    projectSyntax: '+Lisbon Weekend',
    tagSyntax: '#food',
    noteSyntax: '[[Lisbon Notes]]',
    parsedDate: 'Fri, Aug 7 · 7:00 PM',
    parsedPriority: 'High',
    parsedProject: 'Lisbon Weekend',
    parsedTag: '#food',
    parsedNote: 'Lisbon Notes'
  },
  {
    id: 'review',
    label: 'Weekly review',
    title: 'Clear inbox & review week',
    dateSyntax: 'every sunday 6pm',
    prioritySyntax: '!medium',
    projectSyntax: '+Personal',
    tagSyntax: '#ritual',
    noteSyntax: '[[Sunday Review]]',
    parsedDate: 'Weekly · Sun 6:00 PM',
    parsedPriority: 'Medium',
    parsedProject: 'Personal',
    parsedTag: '#ritual',
    parsedNote: 'Sunday Review'
  }
] as const

export const REPEAT_WEEKDAYS = [
  { id: 'mon', short: 'M', label: 'Monday', defaultActive: true },
  { id: 'tue', short: 'T', label: 'Tuesday', defaultActive: false },
  { id: 'wed', short: 'W', label: 'Wednesday', defaultActive: false },
  { id: 'thu', short: 'T', label: 'Thursday', defaultActive: true },
  { id: 'fri', short: 'F', label: 'Friday', defaultActive: false },
  { id: 'sat', short: 'S', label: 'Saturday', defaultActive: false },
  { id: 'sun', short: 'S', label: 'Sunday', defaultActive: false }
] as const

export interface ProjectStatusRow {
  readonly id: string
  readonly name: string
  readonly category: 'To Do' | 'In Progress' | 'Done'
  readonly color: string
}

export const INITIAL_PROJECT_STATUSES: readonly ProjectStatusRow[] = [
  { id: 'todo', name: 'To Do', category: 'To Do', color: '#A8A29E' },
  { id: 'booking', name: 'Booking', category: 'In Progress', color: '#3B82F6' },
  { id: 'waiting', name: 'Waiting on Mina', category: 'In Progress', color: '#F59E0B' },
  { id: 'done', name: 'Done', category: 'Done', color: '#16A34A' }
] as const

export interface ProjectHubItem {
  readonly id: string
  readonly tab: 'Tasks' | 'Notes' | 'Events' | 'Files'
  readonly title: string
  readonly meta: string
  readonly color: string
}

export const PROJECT_HUB_ITEMS: readonly ProjectHubItem[] = [
  { id: 'hub-task', tab: 'Tasks', title: 'Book the sardine place', meta: 'Fri', color: '#F59E0B' },
  { id: 'hub-note', tab: 'Notes', title: 'Lisbon Notes', meta: 'note', color: '#4DB6A5' },
  { id: 'hub-event', tab: 'Events', title: 'Dinner with Mina', meta: 'Fri 8 PM', color: '#4AA3C7' },
  { id: 'hub-file', tab: 'Files', title: 'ferry-timetable.pdf', meta: 'file', color: '#DC2626' }
] as const

export type KanbanColumnId = 'todo' | 'booking' | 'done'

export interface KanbanCardItem {
  readonly id: string
  readonly title: string
  readonly priority: 'low' | 'medium' | 'high'
  readonly due: string
  readonly column: KanbanColumnId
  readonly lifted?: boolean
}

export const INITIAL_KANBAN_CARDS: readonly KanbanCardItem[] = [
  { id: 'pack', title: 'Pack light layers', priority: 'low', due: 'Thu', column: 'todo' },
  {
    id: 'share',
    title: 'Share itinerary with Mina',
    priority: 'medium',
    due: 'Today',
    column: 'todo'
  },
  {
    id: 'sardine',
    title: 'Book the sardine place',
    priority: 'high',
    due: 'Fri 8 PM',
    column: 'booking',
    lifted: true
  },
  { id: 'ferry', title: 'Ferry to Cacilhas', priority: 'medium', due: 'Sat', column: 'booking' },
  { id: 'flights', title: 'Book flights', priority: 'medium', due: 'Jul 28', column: 'done' },
  { id: 'flat', title: 'Book the flat', priority: 'high', due: 'Jul 30', column: 'done' }
] as const

export const TASKS_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Calendar',
    title: 'Schedule tasks on your week',
    description: 'Drag a task onto a day or an hour to plan it.',
    to: '/features/calendar',
    badgeTone: 'sky'
  },
  {
    label: 'Notes',
    title: 'Checkboxes turn into tasks',
    description: 'A new checkbox in a note becomes a task.',
    to: '/features/notes',
    badgeTone: 'sage'
  },
  {
    label: 'Journal',
    title: 'See today’s work beside your page',
    description: 'The day’s tasks sit beside each entry.',
    to: '/features/journal',
    badgeTone: 'lilac'
  }
] as const

export const TASKS_FAQ: readonly V2FaqItem[] = [
  {
    id: 'quick-add-syntax',
    question: 'What can I type into quick add?',
    answer:
      'A title plus shorthand: @ for the date and time (@friday 7pm), ! for priority (!low, !medium, !high, !urgent), + for a project, # for tags, [[ to link a note, and a repeat such as “every monday”. memrynote reads it as you type.'
  },
  {
    id: 'repeating-tasks',
    question: 'How do repeating tasks work?',
    answer:
      'Set daily, weekly, monthly, yearly or custom intervals — like every weekday, every other Monday and Thursday, or the first of the month. Repeats can continue indefinitely, end on a date, or stop after a set number of occurrences.'
  },
  {
    id: 'custom-statuses',
    question: 'Can each project have its own statuses?',
    answer:
      'Yes. Every project keeps its own ordered list of statuses with custom names and colors mapped to To Do, In Progress or Done. Moving a task between projects cleanly remaps its status.'
  },
  {
    id: 'bulk-tasks',
    question: 'Can I change many tasks at once?',
    answer:
      'Yes. Select multiple tasks in any list or filtered view to reassign projects, update statuses, shift due dates, change priority or archive them together.'
  },
  {
    id: 'tasks-on-calendar',
    question: 'Do tasks show up on the calendar?',
    answer:
      'Yes. Tasks with due dates appear on your Calendar week and day views, and you can drag unscheduled tasks straight onto an hour slot to timeblock them.'
  },
  {
    id: 'tasks-from-terminal',
    question: 'Can I add tasks from the terminal?',
    answer:
      'Yes. The memry CLI ships alongside the desktop app so you can list, create, complete and filter tasks directly from your terminal or scripts.'
  }
] as const
