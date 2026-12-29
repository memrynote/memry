import type { AllFeatureItem } from './all-features-data'

export const CREATE_A_TASK_INSIDE_A_NOTE_GUIDE: AllFeatureItem = {
  id: 'create-a-task-inside-a-note',
  title: 'Create a task inside a note',
  description:
    'Use /task in a desktop note to create a task you can track in Tasks and open back to its source note.',
  pillar: 'tasks',
  guide: '/features/create-a-task-inside-a-note'
}

export const LINK_A_TASK_TO_A_CANVAS_GUIDE: AllFeatureItem = {
  id: 'link-a-task-to-a-canvas',
  title: 'Link a task to a canvas',
  description: 'Add a canvas to an existing desktop task and open it from the Related section.',
  pillar: 'tasks',
  guide: '/features/link-a-task-to-a-canvas'
}

export const TASK_SCHEDULE_GUIDES: readonly AllFeatureItem[] = [
  {
    id: 'set-a-start-date-for-a-task',
    title: 'Set a start date for a task',
    description:
      'Bring a desktop task into Today when you plan to start, without moving its deadline.',
    pillar: 'tasks',
    guide: '/features/set-a-start-date-for-a-task'
  },
  {
    id: 'set-task-dates-with-natural-language',
    title: 'Set task dates with natural language',
    description: 'Type @tomorrow in desktop Tasks and check the due date and time before saving.',
    pillar: 'tasks',
    guide: '/features/set-task-dates-with-natural-language'
  },
  {
    id: 'set-up-a-recurring-task',
    title: 'Set up a recurring task',
    description:
      'Set a repeat rule, keep the local due time, and see what happens when you finish.',
    pillar: 'tasks',
    guide: '/features/set-up-a-recurring-task'
  }
]
