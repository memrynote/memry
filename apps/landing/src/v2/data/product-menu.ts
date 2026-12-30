export const PRODUCT_FEATURES = [
  {
    id: 'notes',
    label: 'Notes',
    to: '/features/notes',
    title: 'Connect your notes',
    description: 'Write in Markdown. Link a place, a person or a project with [[wiki-links]].'
  },
  {
    id: 'inbox',
    label: 'Inbox',
    to: '/features/inbox',
    title: 'Capture a thought',
    description:
      'Keep links, PDFs and voice memos in one inbox. Transcribe recordings on your device.',
    related: { label: 'Web Clipper', to: '/features/web-clipper' }
  },
  {
    id: 'tasks',
    label: 'Tasks & Projects',
    to: '/features/tasks',
    title: 'Plan your next step',
    description: 'Break a project into tasks. Switch between a list and a Kanban board.'
  },
  {
    id: 'journal',
    label: 'Daily Journal',
    to: '/features/journal',
    title: 'A page for every day',
    description: 'Write about your day, link a note and look back at how your habits change.'
  },
  {
    id: 'calendar',
    label: 'Calendar',
    to: '/features/calendar',
    title: 'See your week',
    description: 'See tasks alongside events. Drag a task onto your calendar to make time for it.'
  },
  {
    id: 'agent',
    label: 'AI Agent',
    to: '/features/ai-agent',
    title: 'Ask your notes',
    description:
      'Turn saved ideas into a plan. Review proposed changes before they reach your notes.'
  }
] as const

export const PRODUCT_APPS = [
  {
    id: 'mobile',
    label: 'Mobile app',
    device: 'iPhone',
    to: '/ios-beta',
    ctaLabel: 'Join the iOS beta',
    title: 'Your inbox on iPhone',
    description: 'Record a thought on a walk. Find it in your inbox when you’re back at your desk.'
  },
  {
    id: 'tablet',
    label: 'Tablet app',
    device: 'iPad',
    to: '/tablet',
    ctaLabel: 'Join the iPad beta',
    title: 'More room on iPad',
    description:
      'Browse your folders while you write, with your notes and sidebar open side by side.'
  },
  {
    id: 'integrations',
    label: 'Integrations',
    to: null,
    title: 'Bring your tools together',
    description: 'Sync calendar events and save your reading highlights as Markdown notes.',
    related: { label: 'CLI', to: '/cli' }
  }
] as const

export type ProductItem = (typeof PRODUCT_FEATURES)[number] | (typeof PRODUCT_APPS)[number]

export const PRODUCT_SHORTCUTS = [
  {
    label: 'Plans',
    links: [
      { label: 'Pro', to: '/pricing' },
      { label: 'Believer', to: '/pricing' }
    ]
  },
  {
    label: 'Made for',
    links: [
      { label: 'Students', to: '/use-cases#students' },
      { label: 'Writers', to: '/use-cases#writers' },
      { label: 'ADHD', to: '/use-cases#adhd' }
    ]
  }
] as const
