import type { V2FaqItem, V2WorksWithCard } from '../../components/V2InnerPrimitives'

export const WEB_CLIPPER_INSTALL_HREF = '/download?highlight=web-clipper#web-clipper'

export const INBOX_PREVIEW_ITEMS = [
  {
    id: 'lisbon',
    kind: 'clip' as const,
    title: 'A local’s guide to Lisbon',
    time: 'just now',
    highlighted: true
  },
  {
    id: 'weeks',
    kind: 'link' as const,
    title: 'Four Thousand Weeks',
    time: '19 min',
    highlighted: false
  },
  {
    id: 'voice',
    kind: 'voice' as const,
    title: 'Voice memo — dinner idea',
    time: '2 h',
    highlighted: false
  },
  {
    id: 'photo',
    kind: 'image' as const,
    title: 'Screenshot — sofa colors',
    time: 'yesterday',
    highlighted: false
  }
] as const

export const FOLDER_PICKER_OPTIONS = ['Inbox', 'Reading', 'Recipes', 'Travel', 'Work'] as const

export const CLIPPER_PERMISSIONS = [
  { permission: 'activeTab', reason: 'the tab you clip' },
  { permission: '127.0.0.1', reason: 'your own app' },
  { permission: 'storage, alarms', reason: 'pairing and retries' }
] as const

export const WEB_CLIPPER_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Inbox',
    title: 'Inbox',
    description: 'Clips wait with your links, voice memos and photos until you file them.',
    to: '/features/inbox',
    badgeTone: 'peach'
  },
  {
    label: 'Notes',
    title: 'Notes',
    description: 'File a clip and it becomes a note you can link to with [[.',
    to: '/features/notes',
    badgeTone: 'sky'
  },
  {
    label: 'AI Agent',
    title: 'AI agent',
    description: 'Ask what you saved about Lisbon. It searches your Inbox and notes.',
    to: '/features/ai-agent',
    badgeTone: 'lilac'
  }
]

export const WEB_CLIPPER_FAQ: readonly V2FaqItem[] = [
  {
    id: 'browsers',
    question: 'Which browsers does it work in?',
    answer:
      'Chrome and Firefox. Install it from the Chrome Web Store or Firefox Add-ons, pin it to the toolbar and send your first page.'
  },
  {
    id: 'desktop-needed',
    question: 'Do I need the desktop app?',
    answer:
      'Yes. The extension clips straight to the memrynote desktop app on your computer over 127.0.0.1—there is no cloud relay in between.'
  },
  {
    id: 'first-clip',
    question: 'What happens the first time I send a page?',
    answer:
      'The extension asks to pair with your local memrynote app. Confirm the pairing once inside memrynote and every clip after that lands directly in your vault.'
  },
  {
    id: 'app-closed',
    question: 'What if memrynote is closed?',
    answer:
      'Sending from the popup opens memrynote and saves the clip. A clip triggered with the keyboard shortcut waits in a local offline queue and syncs in the next time memrynote opens.'
  },
  {
    id: 'privacy',
    question: 'Does the clipper send my pages anywhere else?',
    answer:
      'No. It talks only to your own app on 127.0.0.1 and never sends clipped pages to our servers. With Sync enabled, the saved note is end-to-end encrypted on your device before upload.'
  },
  {
    id: 'pdfs',
    question: 'Can I clip PDFs?',
    answer:
      'Yes. Open any PDF in a browser tab and click the extension to save the file into your vault alongside its source link.'
  },
  {
    id: 'cost',
    question: 'Does the clipper cost anything?',
    answer:
      'No. The browser extension is free and pairs with the free local memrynote desktop app, with no account required.'
  }
]
