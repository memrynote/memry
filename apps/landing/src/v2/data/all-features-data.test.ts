import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import {
  ALL_FEATURES,
  ALPHABET_LETTERS,
  countFeaturesByPillar,
  FEATURE_PILLAR_BY_ID,
  FEATURE_PILLARS,
  FEATURE_SUMMARY_STATS,
  filterFeatures,
  getFeatureLetter,
  groupFeaturesByLetter
} from './all-features-data.ts'

describe('all-features A-Z catalog invariants', () => {
  it('stores every shipped feature in strict alphabetical order with unique IDs and titles', () => {
    assert.equal(ALL_FEATURES.length, 167)
    assert.equal(FEATURE_SUMMARY_STATS[0].value, String(ALL_FEATURES.length))

    const ids = new Set<string>()
    const titles = new Set<string>()
    let previousKey = ''

    for (const feature of ALL_FEATURES) {
      assert.ok(feature.id.length > 0)
      assert.ok(feature.title.trim().length > 0)
      assert.ok(feature.description.trim().length > 20)
      assert.ok(FEATURE_PILLAR_BY_ID[feature.pillar], `Unknown pillar: ${feature.pillar}`)
      assert.ok(!ids.has(feature.id), `Duplicate feature id: ${feature.id}`)
      assert.ok(!titles.has(feature.title), `Duplicate feature title: ${feature.title}`)

      ids.add(feature.id)
      titles.add(feature.title)

      const sortKey = feature.title.toLowerCase()
      if (previousKey) {
        assert.ok(
          previousKey.localeCompare(sortKey, 'en') <= 0,
          `Out-of-order features: "${previousKey}" came before "${sortKey}"`
        )
      }
      previousKey = sortKey
    }
  })

  it('groups features by leading letter and counts every pillar accurately', () => {
    const groups = groupFeaturesByLetter(ALL_FEATURES)
    const groupedCount = groups.reduce((total, group) => total + group.items.length, 0)
    assert.equal(groupedCount, ALL_FEATURES.length)

    for (const group of groups) {
      assert.ok(ALPHABET_LETTERS.includes(group.letter))
      for (const item of group.items) {
        assert.equal(getFeatureLetter(item.title), group.letter)
      }
    }

    const pillarCounts = countFeaturesByPillar(ALL_FEATURES)
    const summed = FEATURE_PILLARS.reduce((total, pillar) => total + pillarCounts[pillar.id], 0)
    assert.equal(summed, ALL_FEATURES.length)
    assert.ok(
      FEATURE_PILLARS.every((pillar) => pillarCounts[pillar.id] > 0),
      'Every displayed pillar tab must represent at least one feature'
    )
  })

  it('filters by pillar, text query, and monospace shortcut or technical trait tags', () => {
    const notesOnly = filterFeatures(ALL_FEATURES, { pillar: 'notes', query: '' })
    assert.ok(notesOnly.length > 0)
    assert.ok(notesOnly.every((item) => item.pillar === 'notes'))

    for (const [title, path] of [
      ['Create a note', '/features/create-a-note'],
      ['Create a note template', '/features/create-a-note-template'],
      ['Use variables in templates', '/features/use-variables-in-templates'],
      ['Set a default template for a folder', '/features/set-a-default-template-for-a-folder'],
      ['Turn an existing note into a template', '/features/turn-an-existing-note-into-a-template'],
      ['Add a cover image', '/features/add-a-cover-image'],
      ['Browse notes in a gallery', '/features/browse-notes-in-a-gallery'],
      ['Visualize a folder as a chart', '/features/visualize-a-folder-as-a-chart'],
      ['Edit multiple notes at once', '/features/edit-multiple-notes-at-once'],
      ['Use a custom icon', '/features/use-a-custom-icon'],
      ['Find and repair broken links', '/features/find-and-repair-broken-links'],
      ['Group notes by property', '/features/group-notes-by-property'],
      ['Find text in the current note', '/features/find-text-in-the-current-note'],
      ['Mind map view', '/features/view-a-note-as-a-mind-map'],
      ['Graph view', '/features/explore-your-notes-in-graph-view'],
      ['Portals', '/features/reuse-a-live-block-with-a-portal'],
      ['Read-only note locks', '/features/lock-a-note-against-edits'],
      ['Version history', '/features/restore-an-earlier-version-of-a-note'],
      [
        'Export a note as Markdown with the CLI',
        '/features/export-a-note-as-markdown-with-the-cli'
      ],
      ['Export to PDF & Markdown', '/features/export-a-note-to-pdf'],
      ['Nested folders & tags', '/features/organize-notes-in-nested-folders'],
      ['Organize notes with tags', '/features/organize-notes-with-tags'],
      ['Properties', '/features/add-properties-to-a-note'],
      ['Wiki-links', '/features/link-two-notes'],
      ['Link to a specific heading', '/features/link-to-a-specific-heading'],
      [
        'Read a note at different levels of detail',
        '/features/read-a-note-at-different-levels-of-detail'
      ],
      [
        'Check spelling and manage dictionary entries',
        '/features/check-spelling-and-manage-dictionary-entries'
      ],
      ['Arrange blocks in columns', '/features/arrange-blocks-in-columns'],
      ['Move blocks within a note', '/features/move-blocks-within-a-note'],
      ['Preview a web link', '/features/preview-a-web-link'],
      ['Add comments to a note', '/features/add-comments-to-a-note'],
      ['Attach files to a note', '/features/attach-files-to-a-note'],
      ['Read a PDF inside a note', '/features/read-a-pdf-inside-a-note'],
      ['Audio & voice blocks', '/features/add-and-play-audio-in-a-note'],
      ['Write equations in LaTeX', '/features/write-equations-in-latex']
    ]) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'notes', query: title })
      assert.equal(matches.find((item) => item.title === title)?.guide, path)
    }

    const fieldFillMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'notes',
      query: 'Fill from note'
    })
    assert.equal(fieldFillMatches[0]?.guide, '/features/suggest-tag-field-values-with-ai')

    const customPromptMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'agent',
      query: 'custom prompt'
    })
    assert.equal(customPromptMatches[0]?.guide, '/features/run-a-custom-prompt-on-selected-text')

    const savedFilterMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'all',
      query: 'Filter notes and save a view'
    })
    assert.equal(
      savedFilterMatches.find((item) => item.title === 'Saved filter presets')?.guide,
      '/features/filter-notes-and-save-a-view'
    )

    const inboxMatches = filterFeatures(ALL_FEATURES, { pillar: 'inbox', query: 'capture an idea' })
    assert.equal(inboxMatches[0]?.guide, '/features/capture-an-idea-in-the-inbox')

    const articleMatches = filterFeatures(ALL_FEATURES, { pillar: 'inbox', query: 'readable copy' })
    assert.equal(articleMatches[0]?.guide, '/features/save-a-readable-copy-of-an-article')

    for (const [query, path] of [
      ['archive a capture', '/features/archive-a-capture'],
      ['sync articles from readwise reader', '/features/sync-articles-from-readwise-reader'],
      ['clip a web page from your browser', '/features/clip-a-web-page-from-your-browser'],
      ['web clipper', '/features/clip-a-web-page-from-your-browser'],
      ['Readwise', '/features/import-highlights-from-readwise'],
      ['inbox triage', '/features/process-an-inbox-item'],
      ['local ai filing', '/features/choose-a-folder-with-local-ai-suggestions'],
      ['choose a folder', '/features/choose-a-folder-with-local-ai-suggestions'],
      ['inbox review reminder', '/features/schedule-an-inbox-review-reminder'],
      ['process an inbox item', '/features/process-an-inbox-item'],
      ['process multiple captures together', '/features/process-multiple-captures-together'],
      ['record a voice memo', '/features/record-a-voice-memo'],
      ['save a social post', '/features/save-a-social-post'],
      ['sticky quick note', '/features/take-a-quick-note-over-another-app'],
      ['take a quick note over another app', '/features/take-a-quick-note-over-another-app'],
      ['filter and search the inbox', '/features/filter-and-search-the-inbox'],
      ['reminders & snooze', '/features/snooze-a-capture'],
      ['snooze a capture', '/features/snooze-a-capture']
    ]) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'inbox', query })
      assert.equal(matches[0]?.guide, path)
    }

    for (const [query, path] of [
      ['quick-add task parser', '/features/create-a-task-with-quick-add'],
      ['create a task with quick add', '/features/create-a-task-with-quick-add'],
      ['Todoist', '/features/import-tasks-from-todoist'],
      ['set a reminder on a note', '/features/set-a-reminder-on-a-note']
    ]) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'tasks', query })
      assert.equal(matches[0]?.guide, path)
    }

    const taskGuideMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'create a task inside a note'
    })
    assert.equal(taskGuideMatches[0]?.guide, '/features/create-a-task-inside-a-note')

    const subtaskMatches = filterFeatures(ALL_FEATURES, { pillar: 'tasks', query: 'subtasks' })
    assert.equal(subtaskMatches[0]?.guide, '/features/break-a-task-into-subtasks')

    const projectStatusMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'project statuses'
    })
    assert.equal(projectStatusMatches[0]?.guide, '/features/customize-project-statuses')

    const projectReviewMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'review a project'
    })
    assert.equal(projectReviewMatches[0]?.guide, '/features/review-a-project-in-the-project-hub')

    const taskDateMatches = filterFeatures(ALL_FEATURES, { pillar: 'tasks', query: 'task dates' })
    assert.equal(taskDateMatches[0]?.guide, '/features/set-task-dates-with-natural-language')

    const startDateMatches = filterFeatures(ALL_FEATURES, { pillar: 'tasks', query: 'start date' })
    assert.equal(startDateMatches[0]?.guide, '/features/set-a-start-date-for-a-task')

    const taskActivityMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'review changes to a task'
    })
    assert.equal(taskActivityMatches[0]?.guide, '/features/review-changes-to-a-task')

    const taskFilterMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'save a task filter'
    })
    assert.equal(taskFilterMatches[0]?.guide, '/features/build-and-save-a-task-filter')

    const groupAndSortMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'group and sort tasks'
    })
    assert.equal(groupAndSortMatches[0]?.guide, '/features/group-and-sort-tasks')

    const defaultProjectMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'choose a default project'
    })
    assert.equal(defaultProjectMatches[0]?.guide, '/features/choose-a-default-project')

    const recurringTaskMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'tasks',
      query: 'recurring task'
    })
    assert.equal(recurringTaskMatches[0]?.guide, '/features/set-up-a-recurring-task')

    const habitGuideMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'journal',
      query: 'track habits'
    })
    assert.equal(habitGuideMatches[0]?.guide, '/features/track-habits-with-journal-properties')

    for (const [query, path] of [
      ['move a block', '/features/move-a-block-to-another-journal-day'],
      ['readwise highlights', '/features/add-daily-readwise-highlights-to-your-journal']
    ]) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'journal', query })
      assert.equal(matches[0]?.guide, path)
    }

    const keyboardShortcutMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'workspace',
      query: 'customize keyboard shortcuts'
    })
    assert.equal(keyboardShortcutMatches[0]?.guide, '/features/customize-keyboard-shortcuts')

    const byShortcut = filterFeatures(ALL_FEATURES, { pillar: 'all', query: '⌘K' })
    assert.deepEqual(
      byShortcut.map((item) => item.id),
      ['full-text-search']
    )
    assert.equal(byShortcut[0]?.guide, '/features/search-the-full-text-of-your-vault')
    for (const [query, path] of [
      ['narrow search results with filters', '/features/narrow-search-results-with-filters'],
      ['search by meaning', '/features/search-by-meaning']
    ]) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'workspace', query })
      assert.equal(matches[0]?.guide, path)
    }

    const mcpGuideMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'agent',
      query: 'localhost mcp'
    })
    assert.equal(mcpGuideMatches[0]?.guide, '/features/connect-an-external-client-over-mcp')

    const byPortalSyntax = filterFeatures(ALL_FEATURES, { pillar: 'all', query: '((' })
    assert.deepEqual(
      byPortalSyntax.map((item) => item.id),
      ['portals']
    )

    const phraseBackup = filterFeatures(ALL_FEATURES, {
      pillar: 'privacy',
      query: 'back up your recovery phrase'
    })
    assert.equal(phraseBackup[0]?.guide, '/features/back-up-your-recovery-phrase')

    const bearMatches = filterFeatures(ALL_FEATURES, { pillar: 'privacy', query: '.bear2bk' })
    assert.equal(bearMatches[0]?.guide, '/features/import-from-bear')

    const appleNotesMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'privacy',
      query: 'NoteStore.sqlite'
    })
    assert.equal(appleNotesMatches[0]?.guide, '/features/import-from-apple-notes')

    const oneNoteMatches = filterFeatures(ALL_FEATURES, { pillar: 'privacy', query: 'onenote' })
    assert.equal(oneNoteMatches[0]?.guide, '/features/import-from-onenote')

    const byCombined = filterFeatures(ALL_FEATURES, { pillar: 'privacy', query: 'xchacha' })
    assert.deepEqual(
      byCombined.map((item) => item.id),
      ['end-to-end-encryption']
    )

    for (const [query, path] of [
      ['google calendar sync', '/features/connect-google-calendar'],
      ['caldav', '/features/connect-a-caldav-account'],
      ['subscribe to an ics calendar', '/features/subscribe-to-an-ics-calendar'],
      ['read-only ics feed', '/features/subscribe-to-an-ics-calendar'],
      ['apple calendar on macos', '/features/show-calendars-from-your-mac']
    ]) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'calendar', query })
      assert.equal(matches[0]?.guide, path)
    }

    for (const query of ['color mode', 'accent tint', 'font family', 'row density']) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'workspace', query })
      assert.ok(matches.some(({ guide }) => guide === '/features/change-the-theme-and-color-mode'))
    }

    const ollamaMatches = filterFeatures(ALL_FEATURES, { pillar: 'agent', query: 'ollama' })
    assert.ok(
      ollamaMatches.some(({ guide }) => guide === '/features/run-a-local-ai-model-with-ollama')
    )

    const taskScheduleMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'calendar',
      query: 'schedule a task'
    })
    assert.equal(taskScheduleMatches[0]?.guide, '/features/schedule-a-task-on-the-calendar')

    const rescheduleMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'calendar',
      query: 'reschedule a calendar event'
    })
    assert.equal(rescheduleMatches[0]?.guide, '/features/reschedule-a-calendar-event')

    const datedNoteMatches = filterFeatures(ALL_FEATURES, {
      pillar: 'calendar',
      query: 'dated notes'
    })
    assert.equal(datedNoteMatches[0]?.guide, '/features/show-dated-notes-on-the-calendar')

    for (const [query, path] of [
      ['add vault items', '/features/add-vault-items-to-a-canvas'],
      ['lay out by property', '/features/arrange-cards-by-property'],
      ['connect cards', '/features/connect-cards-on-a-canvas'],
      ['group cards by similarity', '/features/group-cards-by-similarity'],
      ['link a shape', '/features/link-a-shape-to-a-vault-item'],
      ['organize cards', '/features/organize-cards-into-sections'],
      ['organize canvases', '/features/organize-canvases-in-folders'],
      ['turn a mind map', '/features/turn-a-mind-map-into-a-canvas']
    ]) {
      const matches = filterFeatures(ALL_FEATURES, { pillar: 'canvas', query })
      assert.equal(matches[0]?.guide, path)
    }

    const evernoteMatches = filterFeatures(ALL_FEATURES, { pillar: 'privacy', query: 'enex' })
    assert.equal(evernoteMatches[0]?.guide, '/features/import-from-evernote')

    const empty = filterFeatures(ALL_FEATURES, { pillar: 'calendar', query: 'whisper' })
    assert.equal(empty.length, 0)
  })

  it('links /features from the home page Discover product CTA', () => {
    const homeSource = readFileSync(new URL('../../home/HomeSections.tsx', import.meta.url), 'utf8')
    const closingSource = readFileSync(
      new URL('../components/V2ClosingSections.tsx', import.meta.url),
      'utf8'
    )

    assert.match(
      closingSource,
      /discover:\s*\{\s*to:\s*['"]\/features['"],\s*label:\s*['"]Discover product['"]\s*\}/
    )
    assert.match(homeSource, /<V2FinalCta\s+location="home-closing">/)

    const directorySource = readFileSync(
      new URL('../components/V2AllFeaturesDirectory.tsx', import.meta.url),
      'utf8'
    )
    assert.match(directorySource, /to="\/roadmap"/)
    assert.match(directorySource, /\$\{GITHUB_URL\}\/issues/)
    assert.match(directorySource, /href=\{DISCORD_URL\}/)
  })
})
