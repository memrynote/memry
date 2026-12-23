export interface IosScreenshot {
  src: string
  title: string
  caption: string
  tint: string
  alt: string
}

/** Real screens from the iPhone beta (Debug build, staging sandbox vault). */
export const IOS_SCREENSHOTS: readonly IosScreenshot[] = [
  {
    src: '/screenshots/ios/1-tasks.webp',
    title: 'Tasks',
    caption: 'Due dates, priorities and projects, the same list as your desktop.',
    tint: 'bg-tint-sage',
    alt: 'The Tasks tab on iPhone with overdue tasks, their dates, priorities and projects'
  },
  {
    src: '/screenshots/ios/2-note.webp',
    title: 'Notes',
    caption: 'Tags, properties and images, in the same markdown note.',
    tint: 'bg-tint-sky',
    alt: 'A travel note on iPhone with tags, properties and a cover photo of Istanbul'
  },
  {
    src: '/screenshots/ios/3-journal.webp',
    title: 'Journal',
    caption: 'One page a day, with its links and tasks.',
    tint: 'bg-tint-sand',
    alt: 'A journal day on iPhone with linked notes and tasks'
  },
  {
    src: '/screenshots/ios/4-calendar.webp',
    title: 'Calendar',
    caption: 'Your day with events and tasks together.',
    tint: 'bg-tint-mint',
    alt: 'The calendar day view on iPhone with events and tasks'
  },
  {
    src: '/screenshots/ios/5-inbox.webp',
    title: 'Inbox',
    caption: 'Links, photos and voice memos, sorted when you are ready.',
    tint: 'bg-tint-lilac',
    alt: 'The inbox on iPhone with links, photos and a transcribed voice memo'
  },
  {
    src: '/screenshots/ios/6-properties.webp',
    title: 'Properties',
    caption: 'Every field you track on the desktop, editable on the phone.',
    tint: 'bg-tint-peach',
    alt: 'A book note on iPhone with author, year, rating and status properties'
  },
  {
    src: '/screenshots/ios/7-collections.webp',
    title: 'Your vault',
    caption: 'The same folders, synced and end-to-end encrypted.',
    tint: 'bg-tint-rose',
    alt: 'The Notes tab on iPhone listing vault folders with note counts'
  }
]
