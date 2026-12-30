import type { AllFeatureItem } from './all-features-data'

export const MANAGE_AND_PIN_TABS_GUIDE = {
  id: 'split-panes-tabs',
  title: 'Manage and pin tabs',
  description: 'Pin reference tabs in the desktop tab bar and restore them on relaunch.',
  pillar: 'workspace',
  guide: '/features/manage-and-pin-tabs'
} satisfies AllFeatureItem

export const WORK_IN_SPLIT_PANES_GUIDE = {
  id: 'work-in-split-panes',
  title: 'Work in split panes',
  description: 'Keep a reference in view while you edit another note in a resizable desktop pane.',
  pillar: 'workspace',
  guide: '/features/work-in-split-panes'
} satisfies AllFeatureItem

export const KEYBOARD_SHORTCUTS_FEATURE = {
  id: 'keyboard-shortcuts',
  title: 'Keyboard shortcuts',
  description:
    'Customize keyboard shortcuts for in-app commands like Toggle Sidebar, separate from system-wide hotkeys.',
  pillar: 'workspace',
  guide: '/features/customize-keyboard-shortcuts'
} satisfies AllFeatureItem
