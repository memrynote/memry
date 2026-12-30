import type { AllFeatureItem } from './all-features-data'

export const BREAK_A_TASK_INTO_SUBTASKS_GUIDE: AllFeatureItem = {
  id: 'break-a-task-into-subtasks',
  title: 'Break a task into subtasks',
  description: 'Add steps under a task in the desktop list and track which steps are complete.',
  pillar: 'tasks',
  guide: '/features/break-a-task-into-subtasks'
}

export const BUILD_AND_SAVE_A_TASK_FILTER_GUIDE: AllFeatureItem = {
  id: 'build-and-save-a-task-filter',
  title: 'Build and save a task filter',
  description: 'Combine advanced rules in Tasks and save them to reapply later.',
  pillar: 'tasks',
  guide: '/features/build-and-save-a-task-filter'
}

export const CHOOSE_A_DEFAULT_PROJECT_GUIDE: AllFeatureItem = {
  id: 'choose-a-default-project',
  title: 'Choose a default project',
  description: 'Set where new desktop tasks go and pick a different project for a single task.',
  pillar: 'tasks',
  guide: '/features/choose-a-default-project'
}

export function withObsidianCheckboxGuide(previous: AllFeatureItem): readonly AllFeatureItem[] {
  return [
    previous,
    {
      id: 'convert-obsidian-checkboxes-to-tasks',
      title: 'Convert Obsidian checkboxes to tasks',
      description: 'Turn checkboxes in a copy of your Obsidian vault into MemryNote tasks.',
      pillar: 'privacy',
      guide: '/features/convert-obsidian-checkboxes-to-tasks'
    }
  ]
}

export const CREATE_A_TASK_INSIDE_A_NOTE_GUIDE: AllFeatureItem = {
  id: 'create-a-task-inside-a-note',
  title: 'Create a task inside a note',
  description:
    'Use /task in a desktop note to create a task you can track in Tasks and open back to its source note.',
  pillar: 'tasks',
  guide: '/features/create-a-task-inside-a-note'
}

export const QUICK_ADD_TASK_GUIDE: AllFeatureItem = {
  id: 'quick-add-task-parser',
  title: 'Quick-add task parser',
  description: 'Create a task with Quick Add. Set its date, priority, and tag in one line.',
  pillar: 'tasks',
  guide: '/features/create-a-task-with-quick-add'
}

export const CUSTOMIZE_PROJECT_STATUSES_GUIDE: AllFeatureItem = {
  id: 'customize-project-statuses',
  title: 'Customize project statuses',
  description: 'Add, rename, and reorder the task statuses for one project on desktop.',
  pillar: 'tasks',
  guide: '/features/customize-project-statuses'
}

export const GROUP_AND_SORT_TASKS_GUIDE: AllFeatureItem = {
  id: 'group-and-sort-tasks',
  title: 'Group and sort tasks',
  description:
    'Group desktop tasks by project, sort them by title, or narrow the list with filters.',
  pillar: 'tasks',
  guide: '/features/group-and-sort-tasks'
}

export const IMPORT_TASKS_FROM_TICKTICK_GUIDE: AllFeatureItem = {
  id: 'import-tasks-from-ticktick',
  title: 'Import tasks from TickTick',
  description:
    'Preview a TickTick CSV backup and bring its tasks, lists and subtasks into MemryNote on desktop.',
  pillar: 'tasks',
  guide: '/features/import-tasks-from-ticktick'
}

export const LINK_A_TASK_TO_A_CANVAS_GUIDE: AllFeatureItem = {
  id: 'link-a-task-to-a-canvas',
  title: 'Link a task to a canvas',
  description: 'Add a canvas to an existing desktop task and open it from the Related section.',
  pillar: 'tasks',
  guide: '/features/link-a-task-to-a-canvas'
}

export const REVIEW_A_PROJECT_IN_THE_PROJECT_HUB_GUIDE: AllFeatureItem = {
  id: 'review-a-project-in-the-project-hub',
  title: 'Review a project in the project hub',
  description: 'See what’s still open in a desktop project and check what’s already done.',
  pillar: 'tasks',
  guide: '/features/review-a-project-in-the-project-hub'
}

export const TASK_NOTE_LINKING_GUIDE: AllFeatureItem = {
  id: 'task-note-linking',
  title: 'Task–note linking',
  description: 'Link a task to a note, then reopen the same task from the note’s Linked Tasks.',
  pillar: 'tasks',
  guide: '/features/link-a-task-to-a-note'
}

export const REVIEW_CHANGES_TO_A_TASK_GUIDE: AllFeatureItem = {
  id: 'review-changes-to-a-task',
  title: 'Review changes to a task',
  description: 'Check past due dates and other edits in the desktop task activity timeline.',
  pillar: 'tasks',
  guide: '/features/review-changes-to-a-task'
}

export const SET_A_REMINDER_ON_A_NOTE_GUIDE: AllFeatureItem = {
  id: 'set-a-reminder-on-a-note',
  title: 'Set a reminder on a note',
  description: 'Schedule a note reminder on desktop and reopen the picker to check the saved time.',
  pillar: 'tasks',
  guide: '/features/set-a-reminder-on-a-note'
}

export const SET_A_START_DATE_FOR_A_TASK_GUIDE: AllFeatureItem = {
  id: 'set-a-start-date-for-a-task',
  title: 'Set a start date for a task',
  description:
    'Bring a desktop task into Today when you plan to start, without moving its deadline.',
  pillar: 'tasks',
  guide: '/features/set-a-start-date-for-a-task'
}

export const SET_TASK_DATES_GUIDE: AllFeatureItem = {
  id: 'set-task-dates-with-natural-language',
  title: 'Set task dates with natural language',
  description: 'Type @tomorrow in desktop Tasks and check the due date and time before saving.',
  pillar: 'tasks',
  guide: '/features/set-task-dates-with-natural-language'
}

export const SET_UP_A_RECURRING_TASK_GUIDE: AllFeatureItem = {
  id: 'set-up-a-recurring-task',
  title: 'Set up a recurring task',
  description: 'Set a repeat rule, keep the local due time, and see what happens when you finish.',
  pillar: 'tasks',
  guide: '/features/set-up-a-recurring-task'
}

export const UPDATE_MULTIPLE_TASKS_AT_ONCE_GUIDE: AllFeatureItem = {
  id: 'bulk-actions',
  title: 'Update multiple tasks at once',
  description: 'Use bulk actions in desktop Tasks to set one due date for several tasks.',
  pillar: 'tasks',
  guide: '/features/update-multiple-tasks-at-once'
}
