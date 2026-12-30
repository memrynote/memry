import type { AllFeatureItem } from './all-features-data'

export const KEYBOARD_SHORTCUTS_FEATURE = {
  id: 'keyboard-shortcuts',
  title: 'Keyboard shortcuts',
  description:
    'Customize keyboard shortcuts for in-app commands like Toggle Sidebar, separate from system-wide hotkeys.',
  pillar: 'workspace',
  guide: '/features/customize-keyboard-shortcuts'
} satisfies AllFeatureItem
