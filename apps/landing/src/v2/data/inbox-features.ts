import type { AllFeatureItem } from './all-features-data'

export const CAPTURE_IDEA_GUIDE: AllFeatureItem = {
  id: 'capture-an-idea-in-the-inbox',
  title: 'Capture an idea in the inbox',
  description: 'Save a quick thought in the desktop inbox and find it under Today.',
  pillar: 'inbox',
  guide: '/features/capture-an-idea-in-the-inbox'
}

export const SAVE_READABLE_ARTICLE_GUIDE: AllFeatureItem = {
  id: 'save-a-readable-copy-of-an-article',
  title: 'Save a readable copy of an article',
  description: 'Paste a link into the desktop inbox and file the readable text as a note.',
  pillar: 'inbox',
  guide: '/features/save-a-readable-copy-of-an-article'
}

export const INBOX_TRIAGE: AllFeatureItem = {
  id: 'inbox-triage',
  title: 'Inbox triage',
  description: 'Open an inbox capture and decide whether to file, convert, archive, or snooze it.',
  pillar: 'inbox',
  guide: '/features/process-an-inbox-item'
}
