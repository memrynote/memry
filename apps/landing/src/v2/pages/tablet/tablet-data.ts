import type { TestflightDoneMessages } from '../../components/TestflightInviteForm'

export const TABLET_HERO_SHOT = {
  lightSrc: '/hero-v2/ipad/light/notes.webp',
  darkSrc: '/hero-v2/ipad/dark/notes.webp',
  width: 1100,
  height: 824,
  label: 'Notes on iPad',
  alt: 'memrynote on iPad showing the sidebar, folder tree, tags and a full Markdown note side by side'
} as const

export const TABLET_IN_BETA_ITEMS = [
  { title: 'Split view', detail: 'Sidebar, folders and your full note side by side' },
  { title: 'Notes', detail: 'Write and edit in Markdown, with tags and properties' },
  { title: 'Keyboard shortcuts', detail: 'Navigate and format fast with an external keyboard' },
  { title: 'Tasks', detail: 'Plan and check off, same list as desktop' },
  { title: 'Journal', detail: 'One page a day, with its links and tasks' },
  { title: 'Calendar', detail: 'Your day and week with events and tasks together' },
  { title: 'Inbox & voice memos', detail: 'Clipped links, photos and on-device transcription' },
  { title: 'Same vault', detail: 'Synced with macOS, Windows, Linux and iPhone when sync is on' }
] as const

export const TABLET_DESKTOP_ONLY_ITEMS = ['Home boards', 'Graph', 'Canvas', 'Agent Chat'] as const

export const TABLET_DONE_MESSAGE: TestflightDoneMessages = {
  success:
    'You’re in. Apple is sending your TestFlight invite to that address. Check your spam folder if it does not show up.',
  resent:
    'You were already invited, so Apple is sending your TestFlight invite again. Check your spam folder if it does not show up.',
  joined:
    'You already joined the beta with this address. Open the TestFlight app on your iPad to install or update memrynote.'
}
