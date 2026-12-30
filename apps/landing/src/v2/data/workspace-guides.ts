import type { AllFeatureItem } from './all-features-data'

export const KEYBOARD_SHORTCUTS_FEATURE = {
  id: 'keyboard-shortcuts',
  title: 'Keyboard shortcuts',
  description: '30+ customizable shortcuts across navigation, capture, triage and formatting.',
  pillar: 'workspace'
} satisfies AllFeatureItem

export const NAVIGATE_WITH_KEYBOARD_HINTS_GUIDE = {
  id: 'navigate-with-keyboard-hints',
  title: 'Navigate with keyboard hints',
  description: 'Show letter badges on desktop controls and type a code to switch tabs.',
  pillar: 'workspace',
  guide: '/features/navigate-with-keyboard-hints'
} satisfies AllFeatureItem
