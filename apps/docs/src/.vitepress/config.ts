import { defineConfig } from 'vitepress'

export default defineConfig({
  lang: 'en-US',
  title: 'memrynote Docs',
  description: 'Documentation for memrynote, a private offline-first workspace.',
  cleanUrls: true,
  lastUpdated: true,
  sitemap: {
    hostname: 'https://docs.memrynote.com'
  },
  transformHead: ({ page }) => {
    const path = page.replace(/index\.md$/, '').replace(/\.md$/, '')
    return [['link', { rel: 'canonical', href: `https://docs.memrynote.com/${path}` }]]
  },
  head: [
    ['meta', { name: 'theme-color', content: '#111827' }],
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }]
  ],
  themeConfig: {
    logo: '/favicon.svg',
    siteTitle: 'memrynote Docs',
    nav: [
      { text: 'Install', link: '/guide/install' },
      { text: 'User Guide', link: '/user-guide/notes/editing' },
      { text: 'Architecture', link: '/architecture' },
      { text: 'Contribute', link: '/contributing' },
      { text: 'GitHub', link: 'https://github.com/memrynote/memry' }
    ],
    sidebar: unifiedSidebar(),
    search: {
      provider: 'local'
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/memrynote/memry' }],
    editLink: {
      pattern: 'https://github.com/memrynote/memry/edit/main/apps/docs/src/:path',
      text: 'Edit this page on GitHub'
    },
    footer: {
      message: 'Released under the GNU GPL v3.0.',
      copyright: 'Copyright © 2026-present memrynote'
    },
    outline: {
      level: [2, 3]
    }
  }
})

function unifiedSidebar() {
  return [
    {
      text: 'Start Here',
      collapsed: false,
      items: [
        { text: 'Install memrynote', link: '/guide/install' },
        { text: 'First Run & Vault Setup', link: '/guide/first-run' },
        { text: 'A Tour of memrynote', link: '/guide/tour' }
      ]
    },
    {
      text: 'User Guide',
      collapsed: false,
      items: [
        { text: 'Importing Notes', link: '/user-guide/import' },
        { text: 'Readwise', link: '/user-guide/readwise' },
        {
          text: 'Notes',
          collapsed: true,
          items: [
            { text: 'Creating & Editing', link: '/user-guide/notes/editing' },
            { text: 'Wiki Links & Backlinks', link: '/user-guide/notes/wiki-links' },
            { text: 'Portals', link: '/user-guide/notes/portals' },
            { text: 'Properties & Tags', link: '/user-guide/notes/properties-tags' },
            { text: 'Tags With Fields', link: '/user-guide/notes/tags-with-fields' },
            { text: 'Attachments', link: '/user-guide/notes/attachments' },
            { text: 'Custom Icons', link: '/user-guide/notes/custom-icons' },
            { text: 'Read-Only Locks', link: '/user-guide/notes/read-only-locks' },
            { text: 'Cover Image', link: '/user-guide/notes/cover-image' },
            { text: 'Bookmarks & Reminders', link: '/user-guide/notes/bookmarks-reminders' },
            { text: 'Find in Page', link: '/user-guide/notes/find-in-page' },
            { text: 'Folding Long Notes', link: '/user-guide/notes/folding' },
            { text: 'Mind Map', link: '/user-guide/notes/mind-map' },
            { text: 'Version History', link: '/user-guide/notes/version-history' },
            { text: 'Writing Tools', link: '/user-guide/notes/writing-tools' }
          ]
        },
        {
          text: 'Journal',
          collapsed: true,
          items: [
            { text: 'Daily Entries', link: '/user-guide/journal/daily-entries' },
            { text: 'Calendar Navigation', link: '/user-guide/journal/calendar-navigation' },
            { text: 'Templates & Settings', link: '/user-guide/journal/templates-settings' },
            { text: 'Journal on iPhone', link: '/user-guide/journal/on-iphone' }
          ]
        },
        {
          text: 'Tasks',
          collapsed: true,
          items: [
            { text: 'Capturing Tasks', link: '/user-guide/tasks/capturing' },
            { text: 'List vs Kanban', link: '/user-guide/tasks/list-vs-kanban' },
            { text: 'Filters & Sorting', link: '/user-guide/tasks/filters-sorting' },
            { text: 'Subtasks & Recurrence', link: '/user-guide/tasks/subtasks-recurrence' },
            { text: 'Bulk Actions', link: '/user-guide/tasks/bulk-actions' },
            { text: 'Activity Log', link: '/user-guide/tasks/activity-log' },
            { text: 'Drag & Drop', link: '/user-guide/tasks/drag-and-drop' },
            { text: 'Tasks on iPhone', link: '/user-guide/tasks/on-iphone' },
            { text: 'Import from Todoist', link: '/user-guide/tasks/import-todoist' },
            { text: 'Import from TickTick', link: '/user-guide/tasks/import-ticktick' },
            { text: 'Import from Obsidian Tasks', link: '/user-guide/tasks/import-obsidian' }
          ]
        },
        {
          text: 'Inbox',
          collapsed: true,
          items: [
            { text: 'Capturing to Inbox', link: '/user-guide/inbox/capturing' },
            { text: 'Triage Mode', link: '/user-guide/inbox/triage' },
            { text: 'Daily Review Reminder', link: '/user-guide/inbox/review-reminder' },
            { text: 'Filters & Views', link: '/user-guide/inbox/filters' },
            { text: 'Snooze & Archive', link: '/user-guide/inbox/snooze-archive' },
            { text: 'Insights', link: '/user-guide/inbox/health' },
            { text: 'Inbox on iPhone', link: '/user-guide/inbox/on-iphone' }
          ]
        },
        {
          text: 'Canvas',
          collapsed: true,
          items: [
            { text: 'Overview', link: '/user-guide/canvas/overview' },
            { text: 'Organizing Canvases', link: '/user-guide/canvas/organizing' },
            { text: 'Cards & Links', link: '/user-guide/canvas/cards-and-links' },
            { text: 'Sections & Categorizing', link: '/user-guide/canvas/sections' },
            { text: 'Sync & Limits', link: '/user-guide/canvas/sync-and-limits' }
          ]
        },
        {
          text: 'Workspace',
          collapsed: true,
          items: [
            { text: 'Home Dashboard', link: '/user-guide/home-dashboard' },
            { text: 'Projects', link: '/user-guide/projects' },
            { text: 'Calendar', link: '/user-guide/calendar' },
            {
              text: 'CalDAV Calendars',
              link: '/user-guide/caldav/',
              collapsed: true,
              items: [
                { text: 'Apple iCloud', link: '/user-guide/caldav/icloud' },
                { text: 'Fastmail', link: '/user-guide/caldav/fastmail' },
                { text: 'Nextcloud', link: '/user-guide/caldav/nextcloud' },
                { text: 'Radicale and Baïkal', link: '/user-guide/caldav/self-hosted' },
                { text: 'Zoho', link: '/user-guide/caldav/zoho' },
                { text: 'Yahoo', link: '/user-guide/caldav/yahoo' },
                { text: 'mailbox.org', link: '/user-guide/caldav/mailbox-org' },
                { text: 'Posteo', link: '/user-guide/caldav/posteo' },
                { text: 'Synology', link: '/user-guide/caldav/synology' }
              ]
            },
            { text: 'Search', link: '/user-guide/search' },
            { text: 'Scanning on iPhone & iPad', link: '/user-guide/lens' },
            { text: 'Widgets on iPhone', link: '/user-guide/iphone-widgets' },
            { text: 'Command Palette', link: '/user-guide/command-palette' },
            { text: 'Command Line', link: '/user-guide/cli' },
            { text: 'Raycast', link: '/user-guide/raycast' },
            { text: 'Templates', link: '/user-guide/templates' },
            { text: 'Sticky', link: '/user-guide/sticky' },
            { text: 'Tabs & Split View', link: '/user-guide/tabs-split-view' },
            { text: 'Folder View', link: '/user-guide/folder-view' },
            { text: 'Day Panel', link: '/user-guide/day-panel' },
            { text: 'Snooze & Reminders', link: '/user-guide/snooze-reminders' },
            { text: 'FAQ', link: '/user-guide/faq' }
          ]
        },
        {
          text: 'AI Features',
          collapsed: true,
          items: [
            { text: 'Inline AI Menu', link: '/user-guide/ai/inline-menu' },
            { text: 'Embeddings & Semantic Search', link: '/user-guide/ai/embeddings-search' },
            { text: 'Agent Chat & MCP Server', link: '/user-guide/ai/agent-mcp' },
            { text: 'Agent Backends', link: '/user-guide/ai/agent-backends' },
            { text: 'Agent API Reference', link: '/user-guide/ai/agent-api-reference' },
            { text: 'Voice Transcription', link: '/user-guide/ai/voice-transcription' },
            { text: 'Provider Setup', link: '/user-guide/ai/provider-setup' }
          ]
        },
        {
          text: 'Sync & Devices',
          collapsed: true,
          items: [
            { text: 'How Sync Works', link: '/user-guide/sync/how-sync-works' },
            { text: 'Linking Another Device', link: '/user-guide/sync/linking-devices' },
            { text: 'Account on the Web', link: '/user-guide/sync/web-account' },
            { text: 'iPhone: Free Use and Plans', link: '/user-guide/sync/iphone-plans' },
            { text: 'Recovery Key', link: '/user-guide/sync/recovery-rotation' },
            { text: 'Conflict & Health', link: '/user-guide/sync/conflict-health' }
          ]
        },
        {
          text: 'Reference',
          collapsed: true,
          items: [
            { text: 'Settings Reference', link: '/user-guide/settings' },
            { text: 'CLI Reference', link: '/user-guide/cli-reference' },
            { text: 'Menu Bar', link: '/user-guide/menu-bar' },
            { text: 'Keyboard Shortcuts', link: '/user-guide/keyboard-shortcuts' }
          ]
        }
      ]
    },
    {
      text: 'Architecture',
      collapsed: true,
      items: [
        { text: 'Overview', link: '/architecture' },
        { text: 'Monorepo Layout', link: '/architecture/monorepo' },
        { text: 'Desktop Runtime', link: '/architecture/desktop-runtime' },
        { text: 'Local Storage (Dual SQLite)', link: '/architecture/local-storage' },
        { text: 'IPC Boundary', link: '/architecture/ipc' },
        { text: 'CRDT & Notes Sync', link: '/architecture/crdt' },
        { text: 'Vault Files', link: '/architecture/vault-files' },
        { text: 'Notes and Folders', link: '/architecture/notes-and-folders' },
        { text: 'Sync Protocol', link: '/architecture/sync-protocol' },
        { text: 'Vault Packs', link: '/architecture/vault-packs' },
        { text: 'Cryptography', link: '/architecture/cryptography' },
        { text: 'Security White Paper', link: '/architecture/security-white-paper' },
        { text: 'Sync Item Handlers', link: '/architecture/sync-handlers' },
        { text: 'Calendar Providers', link: '/architecture/calendar-providers' },
        { text: 'Readwise Vault Formats', link: '/architecture/readwise-vault-formats' },
        { text: 'Observability & Telemetry', link: '/architecture/observability' },
        { text: 'Quit and Shutdown', link: '/architecture/shutdown' }
      ]
    },
    {
      text: 'Contribute',
      collapsed: true,
      items: [
        { text: 'Setting Up', link: '/contributing' },
        { text: 'Repo Workflow', link: '/contribute/workflow' },
        { text: 'Testing', link: '/contribute/testing' },
        { text: 'Performance', link: '/contribute/performance' },
        { text: 'Desktop App', link: '/contribute/desktop-tauri' },
        { text: 'Electron profile format', link: '/contribute/electron-profile-format' },
        { text: 'Releasing', link: '/contribute/releasing' },
        { text: 'Release Parity Checklist', link: '/contribute/release-checklist' },
        { text: 'Common Gotchas', link: '/contribute/gotchas' }
      ]
    },
    {
      text: 'Project',
      collapsed: true,
      items: [
        { text: 'Features Overview', link: '/features' },
        { text: 'Roadmap', link: '/roadmap' }
      ]
    }
  ]
}
