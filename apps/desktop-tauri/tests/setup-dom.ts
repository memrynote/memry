/**
 * DOM-specific test setup.
 * Only runs for renderer workspace tests.
 */

import '@testing-library/jest-dom/vitest'
import { vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { use as addI18nextPlugin } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { IcuFormatter } from '@memry/i18n/shared'
import { RESOURCES } from '@memry/i18n/locales'
import { resetVaultStatusCache } from '@/lib/vault-status-cache'
import type { AgentPreferencesUpdate } from '../src/generated/bindings'

// ============================================================================
// i18n singleton: initialize English so components using useT without an
// explicit <I18nextProvider> get real translations (not raw keys). Tests that
// need a specific locale wrap the render in their own <I18nextProvider>.
// initAsync: false makes init synchronous.
// ============================================================================

void addI18nextPlugin(IcuFormatter)
  .use(initReactI18next)
  .init({
    lng: 'en',
    fallbackLng: 'en',
    ns: ['common', 'inbox', 'notes', 'journal', 'calendar', 'settings', 'errors', 'menu'],
    defaultNS: 'common',
    resources: RESOURCES,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
    initAsync: false
  })

// The renderer logger writes to the console; tests that assert on log calls read these spies.
vi.mock('@/lib/logger', () => {
  const createLogger = () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
    log: vi.fn()
  })

  return { log: createLogger(), createLogger }
})

// ============================================================================
// The generated Tauri bindings, as the vault service, the notes service, the updater store and
// the window service reach them. Component tests drive them through the `window.api.vault`,
// `window.api.notes`, `window.api.updater` and window-function mocks below (the Electron names),
// so the bindings forward to them: the owners' own tests (services/vault-service.test.ts,
// services/notes-service.test.ts, hooks/use-app-updater.test.tsx) mock the bindings directly.
// ============================================================================

vi.mock('../src/generated/bindings', () => {
  const vault = () => window.api.vault
  // `window.api.notes` is typed without the ported reads (preload/index.d.ts); the mock below
  // still provides them, for component tests to drive.
  const notes = () =>
    window.api.notes as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  // The preload type no longer declares the ported updater; the mock below still provides it.
  const updater = () =>
    (window.api as unknown as { updater: Record<string, (...args: unknown[]) => unknown> }).updater
  const api = () =>
    window.api as unknown as Record<string, (handler: (payload?: unknown) => void) => () => void>
  // `window.api.tags` is typed without the ported tag methods; component tests still set them.
  const tags = () =>
    window.api.tags as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  // Component tests answer a tag write in Electron's envelope; a command answers, or rejects.
  const answered = async <T>(
    call: Promise<unknown>,
    pick: (result: Record<string, unknown>) => T
  ): Promise<T> => {
    const result = ((await call) ?? {}) as Record<string, unknown>
    if (result.success === false)
      throw new Error(typeof result.error === 'string' ? result.error : '')
    return pick(result)
  }
  // `window.api.bookmarks` and `window.api.recents` are typed as Electron's; tests set any method.
  const bookmarks = () =>
    window.api.bookmarks as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  const recents = () =>
    (
      window.api as unknown as {
        recents?: Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>
      }
    ).recents
  // `window.api.properties` is typed without merge and rename; component tests still set them.
  const properties = () =>
    window.api.properties as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  const written = (result: Record<string, unknown>) => ({
    properties: result.properties ?? {},
    removed: result.removed ?? []
  })
  // `window.api.journal` is typed without the ported journal methods; component tests still set them.
  const journal = () =>
    window.api.journal as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  // `window.api.calendar` is off `window.api`'s type; component tests still set it.
  const calendar = () =>
    (
      window.api as unknown as {
        calendar: Record<string, (...args: unknown[]) => Promise<unknown>>
      }
    ).calendar
  // The locks are off `window.api`'s type; component tests still set `window.api.vaultLocks`.
  const vaultLocks = () =>
    (window.api as unknown as { vaultLocks: Record<string, (...args: unknown[]) => unknown> })
      .vaultLocks
  // The window functions are off `window.api`'s type; the mock below still provides them.
  const win = () => window.api as unknown as Record<string, (...args: unknown[]) => unknown>
  const definition = async (result: Promise<unknown>) => {
    const answer = (await result) as
      | { success?: boolean; definition?: unknown; error?: string }
      | undefined
    if (answer?.success === false) throw new Error(answer.error ?? '')
    return answer?.definition ?? null
  }
  const done = async (result: Promise<unknown>) => {
    await result
    return null
  }
  // Electron delivered statuses in order on one pipe; Rust orders its statuses by revision.
  // Each status a test hands over is the newest so far, in the order it arrives.
  let revision = 0
  const revised = (status: unknown) => ({ ...(status as object), revision: ++revision })
  // The fold bridge is off `window.api`'s type; the mock below still provides it.
  const noteFold = () =>
    (
      window.api as unknown as {
        noteFold: {
          get: (noteId: string) => Promise<unknown>
          retry: (noteId?: string) => Promise<unknown>
          getLastRun: () => Promise<unknown>
          onUpdated: (handler: (payload?: unknown) => void) => () => void
        }
      }
    ).noteFold
  const event = (
    subscribe: () => (handler: (payload?: unknown) => void) => () => void,
    wrap = (p: unknown) => p
  ) => ({
    listen: async (handler: (received: { payload: unknown }) => void) =>
      subscribe()((payload) => handler({ payload: wrap(payload) }))
  })
  // `window.api.folderView` keeps the Electron names; component tests still set them.
  const folderView = () =>
    (
      window.api as unknown as {
        folderView: Record<string, (...args: unknown[]) => Promise<unknown>>
      }
    ).folderView
  const viewWrite = async (result: Promise<unknown>) => {
    const answer = (await result) as { success?: boolean; error?: string } | undefined
    if (answer?.success === false) throw new Error(answer.error ?? '')
    return null
  }
  // `window.api.tasks` keeps the Electron names and envelopes; component tests still set them.
  const tasks = () =>
    window.api.tasks as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  const listedTasks = async (result: Promise<unknown>) =>
    ((await result) as { tasks?: unknown[] } | undefined)?.tasks ?? []
  // `window.api.inbox` keeps the Electron names; component tests still set the bulk, snooze,
  // filing-suggestion, query, capture and edit calls (the query calls answer in the command view
  // shapes).
  const inbox = () =>
    window.api.inbox as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  return {
    commands: {
      appInfo: () => Promise.resolve({}),
      // No link from outside the app is held (services/deep-link-service.ts).
      deepLinkTakePendingLink: () => Promise.resolve(null),
      // The agent preferences the composer reads when it mounts.
      agentGetPreferences: () =>
        Promise.resolve({ accessMode: 'vault_only', toolApprovalMode: 'always_accept' }),
      agentSetPreferences: (input: AgentPreferencesUpdate) =>
        Promise.resolve({ accessMode: 'vault_only', toolApprovalMode: 'always_accept', ...input }),
      clipboardWriteSensitive: () => Promise.resolve(null),
      clipboardClearSensitive: () => Promise.resolve(null),
      inboxBulkFile: (input: unknown) => inbox().bulkFile(input),
      inboxBulkArchive: (input: unknown) => inbox().bulkArchive(input),
      inboxBulkTag: (input: unknown) => inbox().bulkTag(input),
      inboxBulkSnooze: (input: unknown) => inbox().bulkSnooze(input),
      inboxSnooze: (input: unknown) => inbox().snooze(input),
      inboxUnsnooze: (itemId: string) => inbox().unsnooze(itemId),
      inboxGetSnoozed: () => inbox().getSnoozed(),
      inboxCaptureLink: (input: unknown) => inbox().captureLink(input),
      inboxPreviewLink: (url: string) => inbox().previewLink(url),
      inboxRetryMetadata: (itemId: string) => inbox().retryMetadata(itemId),
      inboxCapturePdf: (input: unknown) => inbox().capturePdf(input),
      inboxCaptureClip: (input: unknown) => inbox().captureClip(input),
      inboxGetSuggestions: (itemId: string) => inbox().getSuggestions(itemId),
      inboxTrackSuggestion: (input: unknown) => inbox().trackSuggestion(input),
      inboxGetStats: () => inbox().getStats(),
      inboxGetPatterns: () => inbox().getPatterns(),
      inboxGetStaleThreshold: () => inbox().getStaleThreshold(),
      inboxSetStaleThreshold: (days: number) => inbox().setStaleThreshold(days),
      inboxListArchived: (input: unknown) => inbox().listArchived(input),
      inboxGetFilingHistory: (input: unknown) => inbox().getFilingHistory(input),
      inboxGetJobs: (input: unknown) => inbox().getJobs(input),
      inboxCaptureText: (input: unknown) => inbox().captureText(input),
      inboxGet: (id: string) => inbox().get(id),
      inboxList: (input: unknown) => inbox().list(input),
      inboxUpdate: (input: unknown) => inbox().update(input),
      inboxArchive: (id: string) => inbox().archive(id),
      inboxUnarchive: (id: string) => inbox().unarchive(id),
      inboxDeletePermanent: (id: string) => inbox().deletePermanent(id),
      inboxUndoFile: (id: string) => inbox().undoFile(id),
      inboxUndoArchive: (id: string) => inbox().undoArchive(id),
      inboxMarkViewed: (itemId: string) => inbox().markViewed(itemId),
      inboxAddTag: (itemId: string, tag: string) => inbox().addTag(itemId, tag),
      inboxRemoveTag: (itemId: string, tag: string) => inbox().removeTag(itemId, tag),
      inboxGetTags: () => inbox().getTags(),
      inboxFile: (input: unknown) => inbox().file(input),
      inboxFileAllStale: () => inbox().fileAllStale(),
      tasksCreate: (input: unknown) => tasks().create(input),
      tasksGet: (id: string) => tasks().get(id),
      tasksUpdate: (input: unknown) => tasks().update(input),
      tasksDelete: (id: string) => tasks().delete(id),
      tasksList: (input: unknown) => tasks().list(input),
      tasksComplete: (input: unknown) => tasks().complete(input),
      tasksUncomplete: (id: string) => tasks().uncomplete(id),
      tasksArchive: (id: string) => tasks().archive(id),
      tasksUnarchive: (id: string) => tasks().unarchive(id),
      tasksMove: (input: unknown) => tasks().move(input),
      tasksReorder: (input: { taskIds: string[]; positions: number[] }) =>
        tasks().reorder(input.taskIds, input.positions),
      tasksDuplicate: (id: string) => tasks().duplicate(id),
      tasksGetSubtasks: (parentId: string) => tasks().getSubtasks(parentId),
      tasksConvertToSubtask: (input: { taskId: string; parentId: string }) =>
        tasks().convertToSubtask(input.taskId, input.parentId),
      tasksConvertToTask: (id: string) => tasks().convertToTask(id),
      tasksProjectCreate: (input: unknown) => tasks().createProject(input),
      tasksProjectGet: (id: string) => tasks().getProject(id),
      tasksProjectUpdate: (input: unknown) => tasks().updateProject(input),
      tasksProjectDelete: (id: string) => tasks().deleteProject(id),
      tasksProjectList: () => tasks().listProjects(),
      tasksProjectArchive: (id: string) => tasks().archiveProject(id),
      tasksProjectReorder: (input: { projectIds: string[]; positions: number[] }) =>
        tasks().reorderProjects(input.projectIds, input.positions),
      tasksProjectLinkItem: (input: unknown) => tasks().linkProjectItem(input),
      tasksProjectUnlinkItem: (input: unknown) => tasks().unlinkProjectItem(input),
      tasksProjectListLinks: (id: string) => tasks().listProjectLinks(id),
      tasksProjectListContents: (id: string) => tasks().listProjectContents(id),
      tasksProjectSetLinkPinned: (input: unknown) => tasks().setProjectLinkPinned(input),
      tasksProjectSetHomeNote: (input: unknown) => tasks().setProjectHomeNote(input),
      tasksProjectListForItem: (input: { itemType: string; itemId: string }) =>
        tasks().listForItem(input.itemType, input.itemId),
      tasksStatusCreate: (input: unknown) => tasks().createStatus(input),
      tasksStatusUpdate: ({ id, ...updates }: { id: string }) => tasks().updateStatus(id, updates),
      tasksStatusDelete: (id: string) => tasks().deleteStatus(id),
      tasksStatusReorder: (input: { statusIds: string[]; positions: number[] }) =>
        tasks().reorderStatuses(input.statusIds, input.positions),
      tasksStatusList: (projectId: string) => tasks().listStatuses(projectId),
      tasksGetTags: () => tasks().getTags(),
      tasksBulkComplete: (input: { ids: string[] }) => tasks().bulkComplete(input.ids),
      tasksBulkDelete: (input: { ids: string[] }) => tasks().bulkDelete(input.ids),
      tasksBulkMove: (input: { ids: string[]; projectId: string }) =>
        tasks().bulkMove(input.ids, input.projectId),
      tasksBulkArchive: (input: { ids: string[] }) => tasks().bulkArchive(input.ids),
      tasksGetStats: () => tasks().getStats(),
      tasksGetToday: () => listedTasks(tasks().getToday()),
      tasksGetUpcoming: (days: number | null) => listedTasks(tasks().getUpcoming(days)),
      tasksGetOverdue: () => listedTasks(tasks().getOverdue()),
      tasksGetLinkedTasks: (noteId: string) => tasks().getLinkedTasks(noteId),
      tasksGetActivity: (input: unknown) => tasks().getActivity(input),
      folderViewGetConfig: async (folderPath: string) => {
        const answer = (await folderView().getConfig(folderPath)) as
          | { config?: unknown }
          | undefined
        return answer?.config ?? null
      },
      folderViewList: (input: unknown) => folderView().listWithProperties(input),
      folderViewAvailableProperties: (scope: unknown) => folderView().getAvailableProperties(scope),
      folderViewGetViews: async (scope: unknown) => {
        const answer = (await folderView().getViews(scope)) as
          | { views?: unknown[]; defaultIndex?: number }
          | undefined
        return {
          views: answer?.views?.length ? answer.views : null,
          defaultIndex: answer?.defaultIndex ?? 0,
          fieldColumns: null
        }
      },
      folderViewSetView: (scope: unknown, view: unknown, previousName: string | null) =>
        viewWrite(
          previousName === null
            ? folderView().setView(scope, view)
            : folderView().setView(scope, view, previousName)
        ),
      folderViewDeleteView: (scope: unknown, viewName: string) =>
        viewWrite(folderView().deleteView(scope, viewName)),
      folderViewSetConfig: (folderPath: string, config: unknown) =>
        viewWrite(folderView().setConfig(folderPath, config)),
      folderViewFolderExists: (folderPath: string) => folderView().folderExists(folderPath),
      folderViewGetFolderSuggestions: (noteId: string) => folderView().getFolderSuggestions(noteId),
      // `openLink` (lib/external-link-guard.ts); a test spies on it to see what was opened.
      shellOpenLink: (_url: string) => Promise.resolve(null),
      // Quick capture's prefill and window calls (services/quick-capture-service.ts); its tests
      // spy on them.
      shellClipboardReadText: () => Promise.resolve(''),
      quickCaptureResize: (_height: number | null) => Promise.resolve(null),
      quickCaptureOpenSettings: (_section: string | null) => Promise.resolve(null),
      vaultSelect: (path: string | null) => vault().select(path ?? undefined),
      vaultCreate: (parent: string, name: string) => vault().create(parent, name),
      vaultGetDefaultParent: () => vault().getDefaultParent(),
      vaultList: () => vault().getAll(),
      vaultGetStatus: () => vault().getStatus().then(revised),
      // The vault notices (hooks/use-vault-notices.tsx): none; its tests mock the bindings.
      vaultNoticesList: () => Promise.resolve({ open: 0, notices: [] }),
      vaultClose: () => vault().close(),
      vaultSwitch: (path: string) => vault().switch(path),
      vaultMoveElectron: (path: string) => vault().moveElectron(path),
      vaultRemove: (path: string) => vault().remove(path),
      vaultReveal: () => vault().reveal(),
      vaultSetIcon: (path: string, icon: string | null) => vault().setIcon(path, icon),
      vaultPrepareSandbox: (reset: boolean | null) => vault().prepareSandbox(reset ?? undefined),
      vaultListAccount: () => vault().listAccount(),
      vaultDeleteFromAccount: (vaultUuid: string) => vault().deleteFromAccount(vaultUuid),
      vaultDownloadRemote: (vaultUuid: string, parent: string | null) =>
        vault().downloadRemote(vaultUuid, parent ?? undefined),
      vaultReindex: () => vault().reindex(),
      vaultGetConfig: () => vault().getConfig(),
      vaultUpdateConfig: (config: Parameters<typeof window.api.vault.updateConfig>[0]) =>
        vault().updateConfig(config),
      // Component tests answer in Electron's envelope; a command answers with the note, or
      // rejects.
      // The native calendar commands (services/calendar-service.ts); component tests answer in
      // the contract's shapes, which the commands send as they are.
      calendarGetRange: (input: unknown) => calendar().getRange(input),
      calendarSearchEvents: (input: unknown) => calendar().searchEvents(input),
      calendarCreateEvent: (input: unknown) => calendar().createEvent(input),
      calendarGetEvent: (id: string) => calendar().getEvent(id),
      calendarUpdateEvent: (input: unknown) => calendar().updateEvent(input),
      calendarDeleteEvent: (id: string) => calendar().deleteEvent(id),
      calendarListLinkedNotes: (input: unknown) => calendar().listLinkedNotes(input),
      calendarGetExternalEvent: (input: unknown) => calendar().getExternalEvent(input),
      calendarPromoteExternalEvent: (input: unknown) => calendar().promoteExternalEvent(input),
      calendarListSources: (input: unknown) => calendar().listSources(input),
      calendarUpdateSourceSelection: (input: unknown) => calendar().updateSourceSelection(input),
      journalGetEntry: (date: string) => journal().getEntry(date),
      journalCreateEntry: (input: unknown) => journal().createEntry(input),
      journalUpdateEntry: (input: unknown) => journal().updateEntry(input),
      journalDeleteEntry: (date: string) => journal().deleteEntry(date),
      journalGetHeatmap: (year: number) => journal().getHeatmap(year),
      journalGetMonthEntries: (year: number, month: number) =>
        journal().getMonthEntries(year, month),
      journalGetYearStats: (year: number) => journal().getYearStats(year),
      journalGetSameDayEntries: (date: string) => journal().getSameDayEntries(date),
      journalGetStreak: () => journal().getStreak(),
      journalGetPropertyRows: (from: string, to: string) => journal().getPropertyRows(from, to),
      journalGetDayContext: (date: string) => journal().getDayContext(date),
      notesCreate: async (input: unknown) => {
        const result = (await notes().create(input)) as
          | { success?: boolean; note?: unknown; error?: string }
          | undefined
        if (!result?.success || !result.note) throw new Error(result?.error ?? '')
        return result.note
      },
      notesGetCarriedTasks: (input: unknown) => notes().getCarriedTasks(input),
      notesDelete: async (id: string) => {
        const result = (await notes().delete(id)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesRename: async (id: string, newTitle: string) => {
        const result = (await notes().rename(id, newTitle)) as
          | { success?: boolean; note?: unknown; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return result?.note
      },
      // A test answers in Electron's envelope, or with the note alone.
      notesUpdate: async (input: unknown) => {
        const result = (await notes().update(input)) as
          | { success?: boolean; note?: unknown; error?: string; tagTemplate?: unknown }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return { note: result?.note ?? result, tagTemplate: result?.tagTemplate }
      },
      notesUndoTagTemplate: async (input: unknown) =>
        ((await notes().undoTagTemplate(input)) as { status: string }).status,
      notesApplyTemplate: async (input: unknown) => {
        const result = (await notes().applyTemplate(input)) as
          | { success?: boolean; note?: unknown; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return result?.note ?? result
      },
      notesMove: async (id: string, newFolder: string) => {
        const result = (await notes().move(id, newFolder)) as
          | { success?: boolean; note?: unknown; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return { note: result?.note, refsKept: null }
      },
      notesReorder: async (folderPath: string, notePaths: string[]) => {
        const result = (await notes().reorder(folderPath, notePaths)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesGetAllPositions: async () => {
        const result = (await notes().getAllPositions()) as
          | { success?: boolean; positions?: unknown; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return result?.positions ?? {}
      },
      notesGet: (id: string) => notes().get(id),
      notesGetByPath: (path: string) => notes().getByPath(path),
      notesGetFile: (id: string) => notes().getFile(id),
      notesList: (options: unknown) => notes().list(options),
      notesExists: (titleOrPath: string) => notes().exists(titleOrPath),
      notesOpenExternal: (id: string) => notes().openExternal(id),
      notesRevealInFinder: (id: string) => notes().revealInFinder(id),
      notesGetLinks: (id: string) => notes().getLinks(id),
      notesResolveByTitle: (title: string) => notes().resolveByTitle(title),
      notesResolveTitles: (titles: string[]) => notes().resolveTitles(titles),
      notesResolveWikiTarget: (target: string) => notes().resolveWikiTarget(target),
      notesGetUnlinkedMentions: (id: string) => notes().getUnlinkedMentions(id),
      // The card's opening travels as `body`; the service reads `bodyText` from it.
      notesPreviewByTitle: async (title: string) => {
        const preview = (await notes().previewByTitle(title)) as {
          bodyText?: string | null
        } | null
        if (!preview) return null
        const { bodyText, ...rest } = preview
        return { ...rest, body: bodyText ?? null }
      },
      notesSetLocalOnly: async (id: string, localOnly: boolean) =>
        ((await notes().setLocalOnly(id, localOnly)) as { note?: unknown } | undefined)?.note,
      notesGetLocalOnlyCount: async () =>
        ((await notes().getLocalOnlyCount()) as { count: number }).count,
      // Component tests answer the definition writes in Electron's envelope; a command answers
      // with the definition, or rejects.
      notesGetPropertyDefinitions: () => notes().getPropertyDefinitions(),
      notesGetPropertyUsage: () => notes().getPropertyUsage(),
      notesListNotesWithProperty: (name: string) => notes().listNotesWithProperty(name),
      notesCreatePropertyDefinition: async (input: unknown) =>
        definition(notes().createPropertyDefinition(input)),
      notesUpdatePropertyDefinition: async (input: unknown) =>
        definition(notes().updatePropertyDefinition(input)),
      notesEnsurePropertyDefinition: (name: string, kind: string) =>
        done(notes().ensurePropertyDefinition(name, kind)),
      notesAddPropertyOption: (name: string, option: unknown) =>
        done(notes().addPropertyOption(name, option)),
      notesAddStatusOption: (name: string, category: string, option: unknown) =>
        done(notes().addStatusOption(name, category, option)),
      notesRemovePropertyOption: (name: string, value: string) =>
        done(notes().removePropertyOption(name, value)),
      notesRenamePropertyOption: (name: string, from: string, to: string) =>
        done(notes().renamePropertyOption(name, from, to)),
      notesUpdateOptionColor: (name: string, value: string, color: string) =>
        done(notes().updateOptionColor(name, value, color)),
      notesDeletePropertyDefinition: (name: string) => done(notes().deletePropertyDefinition(name)),
      notesSetCalendarPropertyVisibility: (name: string, show: boolean) =>
        done(notes().setCalendarPropertyVisibility(name, show)),
      notesGetCalendarPropertyNames: () => notes().getCalendarPropertyNames(),
      notesGetVersions: (noteId: string) => notes().getVersions(noteId),
      notesGetVersion: (snapshotId: string) => notes().getVersion(snapshotId),
      notesRestoreVersion: async (snapshotId: string) => {
        const result = (await notes().restoreVersion(snapshotId)) as
          | { success?: boolean; note?: unknown; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return result?.note ?? null
      },
      notesDeleteVersion: async (snapshotId: string) => {
        const result = (await notes().deleteVersion(snapshotId)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesGetFolders: () => notes().getFolders(),
      notesCreateFolder: async (path: string) => {
        const result = (await notes().createFolder(path)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesRenameFolder: async (oldPath: string, newPath: string) => {
        const result = (await notes().renameFolder(oldPath, newPath)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesCheckFolderDelete: async (path: string) => {
        const result = (await notes().checkFolderDelete?.(path)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesDeleteFolder: async (path: string) => {
        const result = (await notes().deleteFolder(path)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesRevealFolderInFinder: (folderPath: string) =>
        done(notes().revealFolderInFinder(folderPath)),
      notesGetFolderConfig: (folderPath: string) => notes().getFolderConfig(folderPath),
      notesSetFolderConfig: async (folderPath: string, config: unknown) => {
        const result = (await notes().setFolderConfig(folderPath, config)) as
          | { success?: boolean; error?: string }
          | undefined
        if (result?.success === false) throw new Error(result.error ?? '')
        return null
      },
      notesGetFolderTemplate: (folderPath: string) => notes().getFolderTemplate(folderPath),
      // Async, so a test that sets no `window.api.vaultLocks` gets a rejection the store logs.
      vaultLocksList: async () => vaultLocks().list(),
      vaultLocksSet: async (input: unknown) => vaultLocks().set(input),
      tagsGetSchemaSnapshot: () => tags().getSchemaSnapshot(),
      tagsEditSchema: (command: unknown) => tags().editSchema(command),
      tagsPreviewImpact: (query: unknown) => tags().previewImpact(query),
      tagsSearchObjects: (input: unknown) => tags().searchObjects(input),
      tagsGetLinkedHere: (input: unknown) => tags().getLinkedHere(input),
      tagsFillStatus: () => tags().getFillStatus(),
      tagsFillFields: (input: unknown) => tags().fillFields(input),
      tagsGetAllWithCounts: async () =>
        ((await tags().getAllWithCounts()) as { tags: unknown[] }).tags,
      tagsGetNotesByTag: (input: unknown) => tags().getNotesByTag(input),
      tagsUpdateColor: (tag: string, color: string) =>
        answered(tags().updateTagColor({ tag, color }), () => null),
      tagsUpdateIcon: (tag: string, icon: string | null) =>
        answered(tags().updateTagIcon({ tag, icon }), () => null),
      tagsListCategories: () =>
        answered(tags().listCategories(), (result) => result.categories ?? []),
      tagsCreateCategory: (name: string) =>
        answered(tags().createCategory({ name }), (result) => result.category),
      tagsRenameCategory: (id: string, name: string) =>
        answered(tags().renameCategory({ id, name }), () => null),
      tagsDeleteCategory: (id: string) => answered(tags().deleteCategory({ id }), () => null),
      tagsReorder: (input: unknown) => answered(tags().reorder(input), () => null),
      tagsRenameUnfinished: async () => null,
      tagsRenameAbandon: async () => false,
      tagsRename: (input: unknown) =>
        answered(tags().renameTag(input), (result) => ({
          affectedNotes: result.affectedNotes ?? 0,
          failedNoteIds: result.failedNoteIds ?? [],
          bodySkipped: result.bodySkipped ?? false
        })),
      tagsDelete: (tag: string) =>
        answered(tags().deleteTag(tag), (result) => ({
          affectedNotes: result.affectedNotes ?? 0,
          failedNotes: result.failedNotes ?? [],
          retryFinishes: result.retryFinishes ?? true
        })),
      tagsMerge: (input: unknown) =>
        answered(tags().mergeTag(input), (result) => ({
          affectedItems: result.affectedItems ?? 0,
          failedNotes: result.failedNotes ?? [],
          retryFinishes: result.retryFinishes ?? true
        })),
      tagsRemoveFromNote: (input: unknown) => answered(tags().removeTagFromNote(input), () => null),
      propertiesGet: (entityId: string) => properties().get(entityId),
      propertiesSet: (entityId: string, values: unknown, base: unknown) =>
        answered(properties().set(entityId, values, base), written),
      propertiesMerge: (entityId: string, values: unknown) =>
        answered(properties().merge(entityId, values), written),
      propertiesRename: (entityId: string, oldName: string, newName: string) =>
        answered(properties().rename(entityId, oldName, newName), () => null),
      propertiesResolveRefs: (uris: string[]) => properties().resolveRefs(uris),
      updaterGetState: () => updater().getState(),
      updaterCheckForUpdates: () => updater().checkForUpdates(),
      updaterDownloadUpdate: () => updater().downloadUpdate(),
      updaterQuitAndInstall: () => updater().quitAndInstall(),
      updaterSkipVersion: (version: string) => updater().skipVersion(version),
      updaterSetAutoDownload: (enabled: boolean) => updater().setAutoDownload(enabled),
      updaterSetAutoCheck: (enabled: boolean) => updater().setAutoCheck(enabled),
      windowMinimize: () => Promise.resolve(win().windowMinimize()),
      windowToggleMaximize: () => Promise.resolve(win().windowMaximize()),
      windowClose: () => Promise.resolve(win().windowClose()),
      appSetZoomFactor: (factor: number) => Promise.resolve(win().setZoomFactor(factor)),
      shellShowContextMenu: (items: unknown[]) => Promise.resolve(win().showContextMenu(items)),
      // The level only goes into the fold service's failure log; Electron's `get` takes none.
      foldRun: (noteId: string) => noteFold().get(noteId),
      foldRetry: (noteId: string | null) => noteFold().retry(noteId ?? undefined),
      foldGetLastRun: () => noteFold().getLastRun(),
      // Settings > AI and the onboarding read and start the text model; the section's own test
      // mocks the bindings.
      aiGetModelStatus: vi.fn(() =>
        Promise.resolve({
          name: 'EmbeddingGemma 2',
          dimension: 256,
          loaded: false,
          downloaded: false,
          loading: false,
          error: null,
          embeddingCount: 0
        })
      ),
      aiLoadModel: vi.fn(() => Promise.resolve({ success: true })),
      // The first-run wizard's detection; its tests set what a computer has.
      onboardingDetectSources: vi.fn(() =>
        Promise.resolve({ obsidianVaults: [], installedApps: [] })
      ),
      onboardingIsMemryVault: vi.fn(() => Promise.resolve(false)),
      onboardingDetectAgents: vi.fn(() => Promise.resolve([])),
      // Settings > Import, vault activity and the wizard's Import step list the importers; the
      // wizard starts the imports it was given. Their tests set what this build has.
      importList: vi.fn(() => Promise.resolve([])),
      importStart: vi.fn(() =>
        Promise.resolve({ imported: 0, attachments: 0, skipped: 0, failed: [] })
      ),
      aiReindexEmbeddings: vi.fn(() => Promise.resolve({ success: true, computed: 0, skipped: 0 })),
      // Settings > General reads it on mount; the row's own test mocks the bindings.
      ocrLanguagesGetState: () =>
        Promise.resolve({ selected: ['eng'], statuses: { eng: { state: 'ready' } } }),
      // Bookmarks and recents (Step 30a) answer from `window.api.bookmarks` and
      // `window.api.recents`, in the command shapes.
      bookmarksList: async (input: unknown) => {
        const listed = (await bookmarks().list(input)) as { bookmarks?: unknown[] } | unknown[]
        return Array.isArray(listed)
          ? { bookmarks: listed, total: listed.length, hasMore: false }
          : listed
      },
      bookmarksListByType: (itemType: string) => bookmarks().listByType(itemType),
      bookmarksGet: (id: string) => bookmarks().get(id),
      bookmarksGetByItem: (input: unknown) => bookmarks().getByItem(input),
      bookmarksIsBookmarked: async (input: unknown) =>
        (await bookmarks().isBookmarked?.(input)) ?? false,
      bookmarksCreate: (input: unknown) => answered(bookmarks().create(input), (r) => r.bookmark),
      bookmarksToggle: (input: unknown) =>
        answered(bookmarks().toggle(input), (r) => ({
          isBookmarked: r.isBookmarked ?? false,
          bookmark: r.bookmark ?? null
        })),
      bookmarksDelete: (id: string) => done(bookmarks().delete(id)),
      bookmarksReorder: (ids: string[]) => done(bookmarks().reorder(ids)),
      bookmarksBulkCreate: (items: unknown) =>
        answered(bookmarks().bulkCreate(items), (r) => r.createdCount ?? 0),
      bookmarksBulkDelete: (ids: string[]) =>
        answered(bookmarks().bulkDelete(ids), (r) => r.deletedCount ?? 0),
      recentsList: async (limit: number | null) =>
        (await recents()?.list?.(limit ?? undefined)) ?? [],
      recentsRecord: async (input: unknown) =>
        Boolean(
          ((await recents()?.record?.(input)) as { recorded?: boolean } | undefined)?.recorded
        ),
      // HomeTabTitleSync is mounted app-wide; the home board tests mock the service.
      homePagesList: () => Promise.resolve([]),
      // An approval card's preview; the agent chat and body review tests answer it.
      agentPreviewDiff: vi.fn(() => Promise.reject(new Error('No preview in this test')))
    },
    events: {
      vaultStatusChangedEvent: event(() => window.api.onVaultStatusChanged, revised),
      bookmarkCreatedEvent: event(() => api().onBookmarkCreated ?? (() => () => {})),
      bookmarkDeletedEvent: event(() => api().onBookmarkDeleted ?? (() => () => {})),
      bookmarksReorderedEvent: event(() => api().onBookmarksReordered ?? (() => () => {})),
      vaultListChangedEvent: event(() => window.api.onVaultListChanged),
      // The onboarding vault list reloads on it; a test drives it through `onLinkingFinalized`.
      syncLinkingFinalizedEvent: event(() => api().onLinkingFinalized ?? (() => () => {})),
      vaultConfigChangedEvent: event(() => window.api.onVaultConfigChanged),
      vaultErrorEvent: event(
        () => window.api.onVaultError,
        (message) => ({ message })
      ),
      updaterStateChangedEvent: event(() => api().onUpdaterStateChanged),
      menuCommandInvokedEvent: event(() => api().onMenuCommand),
      appNavigationRequestedEvent: event(() => api().onAppNavigationCommand),
      // The Electron payload is the percentage; as built of 100 it maps back to itself.
      vaultIndexProgressEvent: event(
        () => window.api.onVaultIndexProgress,
        (progress) => ({ indexBuilt: progress, indexTotal: 100 })
      ),
      // The icon library (lib/custom-icons-store.ts) refetches on it; its tests mock the service.
      customIconsUpdatedEvent: { listen: async () => () => undefined },
      // The offered-link dialog is mounted app-wide; its own test mocks the bindings.
      externalLinkOfferedEvent: { listen: async () => () => undefined },
      // Pulled pages (services/sync-service.ts); the domain services compose it with their events.
      syncItemSyncedEvent: { listen: async () => () => undefined },
      syncUploadProgressEvent: event(() => api().onUploadProgress ?? (() => () => {})),
      syncDownloadProgressEvent: event(() => api().onDownloadProgress ?? (() => () => {})),
      vaultNoticesChangedEvent: { listen: async () => () => undefined },
      ocrLanguagesChangedEvent: { listen: async () => () => undefined },
      aiEmbeddingProgressEvent: { listen: async () => () => undefined },
      calendarChangedEvent: event(() => api().onCalendarChanged),
      // The refused-write toast (hooks/use-calendar-write-failures.ts) is mounted app-wide.
      calendarWriteFailedEvent: { listen: async () => () => undefined },
      // Calendar event alert notifications (hooks/use-reminder-notifications.ts) are mounted app-wide.
      calendarEventAlertDueEvent: { listen: async () => () => undefined },
      calendarEventAlertClickedEvent: { listen: async () => () => undefined },
      // Rust announces field names only (services/settings-service.ts); its tests mock the bindings.
      settingsChangedEvent: { listen: async () => () => undefined },
      homePageCreatedEvent: { listen: async () => () => undefined },
      homePageUpdatedEvent: { listen: async () => () => undefined },
      homePageDeletedEvent: { listen: async () => () => undefined },
      // The reminder service (services/reminder-service.ts); its own tests mock the bindings.
      reminderCreatedEvent: { listen: async () => () => undefined },
      reminderUpdatedEvent: { listen: async () => () => undefined },
      reminderDeletedEvent: { listen: async () => () => undefined },
      reminderDismissedEvent: { listen: async () => () => undefined },
      reminderSnoozedEvent: { listen: async () => () => undefined },
      reminderDueEvent: { listen: async () => () => undefined },
      reminderClickedEvent: { listen: async () => () => undefined },
      // A link from outside the app (services/deep-link-service.ts); its own tests mock the bindings.
      deepLinkOpenRequestedEvent: { listen: async () => () => undefined },
      inboxSnoozeDueEvent: event(() => api().onInboxSnoozeDue),
      inboxSnoozedEvent: event(() => api().onInboxSnoozed),
      inboxUpdatedEvent: event(() => api().onInboxUpdated),
      inboxCapturedEvent: event(() => api().onInboxCaptured),
      inboxArchivedEvent: event(() => api().onInboxArchived),
      inboxFiledEvent: event(() => api().onInboxFiled),
      inboxOpenItemEvent: event(
        () => api().onInboxOpenItem,
        (itemId) => ({ itemId })
      ),
      inboxMetadataCompleteEvent: event(() => api().onInboxMetadataComplete),
      inboxTranscriptionCompleteEvent: event(() => api().onInboxTranscriptionComplete),
      inboxProcessingErrorEvent: event(() => api().onInboxProcessingError),
      journalEntryCreatedEvent: event(() => api().onJournalEntryCreated),
      journalEntryUpdatedEvent: event(() => api().onJournalEntryUpdated),
      journalEntryDeletedEvent: event(() => api().onJournalEntryDeleted),
      journalExternalChangeEvent: event(() => api().onJournalExternalChange),
      // No Electron channel: a test reaches it through the mock api's `onJournalEventsDropped`.
      journalEventsDroppedEvent: event(() => api().onJournalEventsDropped),
      canvasCreatedEvent: event(() => api().onCanvasCreated),
      canvasUpdatedEvent: event(() => api().onCanvasUpdated),
      canvasDeletedEvent: event(() => api().onCanvasDeleted),
      // No preload channel in Electron; canvas-service.test.ts mocks its own listener.
      canvasTooLargeEvent: { listen: async () => () => undefined },
      noteFoldUpdatedEvent: event(() => noteFold().onUpdated),
      noteCreatedEvent: event(() => api().onNoteCreated),
      noteUpdatedEvent: event(() => api().onNoteUpdated),
      noteDeletedEvent: event(() => api().onNoteDeleted),
      noteRenamedEvent: event(() => api().onNoteRenamed),
      noteMovedEvent: event(() => api().onNoteMoved),
      // No Electron channel: Electron sends every note event.
      noteEventsDroppedEvent: { listen: async () => () => undefined },
      // The outside-edit notice (pages/note/use-replaced-outside-edit.ts) of note and journal
      // editors; its tests mock the service.
      noteOutsideEditKeptEvent: { listen: async () => () => undefined },
      propertyDefinitionChangedEvent: event(() => api().onPropertyDefinitionChanged),
      noteLinksChangedEvent: event(() => api().onLinksChanged),
      noteTagsChangedEvent: event(() => api().onTagsChanged),
      tagColorUpdatedEvent: event(() => api().onTagColorUpdated),
      tagCategoriesChangedEvent: event(() => api().onTagCategoriesChanged),
      tagRenamedEvent: event(() => api().onTagRenamed),
      tagDeletedEvent: event(() => api().onTagDeleted),
      tagsProgressEvent: event(() => api().onTagsProgress),
      vaultLocksChangedEvent: event(() => api().onVaultLocksChanged),
      vaultLocksExternalEditRestoredEvent: event(() => api().onVaultLockExternalEditRestored),
      // Electron's payloads carry the record; the service reads it back by the event's id.
      taskCreatedEvent: event(
        () => api().onTaskCreated,
        (payload) => ({ id: (payload as { task: { id: string } }).task.id })
      ),
      taskUpdatedEvent: event(() => api().onTaskUpdated),
      taskDeletedEvent: event(() => api().onTaskDeleted),
      taskCompletedEvent: event(() => api().onTaskCompleted),
      taskMovedEvent: event(() => api().onTaskMoved),
      // No Electron channel: Electron sends no renderer event for a reorder.
      taskReorderedEvent: { listen: async () => () => undefined },
      taskActivityCreatedEvent: event(() => api().onTaskActivityCreated),
      projectCreatedEvent: event(
        () => api().onProjectCreated,
        (payload) => ({ id: (payload as { project: { id: string } }).project.id })
      ),
      projectUpdatedEvent: event(() => api().onProjectUpdated),
      projectDeletedEvent: event(() => api().onProjectDeleted),
      vaultIndexRecoveredEvent: event(
        () => window.api.onVaultIndexRecovered,
        (recovered) => ({ ...(recovered as object), detail: '' })
      )
    }
  }
})

// ============================================================================
// Cleanup after each test
// ============================================================================

afterEach(() => {
  cleanup()
  // useVault/useVaultList seed from this; one test's vault must not leak into the next.
  resetVaultStatusCache()
})

// ============================================================================
// Mock window.api (Electron preload bridge)
// ============================================================================

const createMockApi = () => ({
  // Window controls
  windowMinimize: vi.fn(),
  windowMaximize: vi.fn(),
  windowClose: vi.fn(),
  setZoomFactor: vi.fn(),
  onAppNavigationCommand: vi.fn(() => () => {}),

  // Native context menu bridge (main-process IPC in production)
  showContextMenu: vi.fn().mockResolvedValue(null),

  noteFold: {
    get: vi.fn(),
    retry: vi.fn().mockResolvedValue(null),
    getLastRun: vi.fn().mockResolvedValue({ status: 'idle', noteId: null }),
    getAgentStatus: vi.fn().mockResolvedValue({
      choice: 'auto',
      available: [{ id: 'claude_cli', label: 'Claude' }],
      resolved: 'Claude'
    }),
    onUpdated: vi.fn().mockReturnValue(() => {})
  },

  // Auto-updater API (used by useAppUpdater on mount)
  updater: {
    getState: vi.fn().mockResolvedValue({
      currentVersion: '0.0.0',
      status: 'unavailable',
      updateSupported: false,
      availableVersion: null,
      releaseName: null,
      releaseDate: null,
      releaseNotes: null,
      downloadProgressPercent: null,
      lastCheckedAt: null,
      error: null
    }),
    checkForUpdates: vi.fn().mockResolvedValue({ status: 'up-to-date' }),
    downloadUpdate: vi.fn().mockResolvedValue({ status: 'downloaded' }),
    quitAndInstall: vi.fn().mockResolvedValue(undefined)
  },

  // Vault API
  vault: {
    select: vi.fn().mockResolvedValue({ success: true, path: '/mock/vault' }),
    create: vi.fn().mockResolvedValue({ success: true }),
    getDefaultParent: vi.fn().mockResolvedValue('/mock/Documents/Memry'),
    getAll: vi.fn().mockResolvedValue({ vaults: [] }),
    getStatus: vi.fn().mockResolvedValue({ isOpen: false }),
    getStartupPath: vi.fn().mockReturnValue(null),
    getConfig: vi.fn().mockResolvedValue({}),
    updateConfig: vi.fn().mockResolvedValue({ success: true }),
    close: vi.fn().mockResolvedValue({ success: true }),
    switch: vi.fn().mockResolvedValue({ success: true }),
    moveElectron: vi.fn().mockResolvedValue({ success: true }),
    remove: vi.fn().mockResolvedValue({ success: true }),
    reindex: vi.fn().mockResolvedValue({ success: true }),
    deleteFromAccount: vi.fn().mockResolvedValue(undefined),
    prepareSandbox: vi.fn().mockResolvedValue({ path: '/userData/Sandbox' }),
    setIcon: vi.fn().mockResolvedValue(undefined)
  },

  // Notes API
  notes: {
    create: vi.fn().mockResolvedValue({ success: true, note: null }),
    get: vi.fn().mockResolvedValue(null),
    getByPath: vi.fn().mockResolvedValue(null),
    getFile: vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue({ success: true }),
    rename: vi.fn().mockResolvedValue({ success: true }),
    move: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    list: vi.fn().mockResolvedValue({ notes: [], total: 0, hasMore: false }),
    getTags: vi.fn().mockResolvedValue([]),
    getLinks: vi.fn().mockResolvedValue({ outgoing: [], incoming: [] }),
    getFolders: vi.fn().mockResolvedValue([]),
    createFolder: vi.fn().mockResolvedValue({ success: true }),
    renameFolder: vi.fn().mockResolvedValue({ success: true }),
    deleteFolder: vi.fn().mockResolvedValue({ success: true }),
    resolveByTitle: vi.fn().mockResolvedValue(null),
    resolveTitles: vi.fn().mockResolvedValue({}),
    resolveWikiTarget: vi.fn().mockResolvedValue(null),
    previewByTitle: vi.fn().mockResolvedValue(null),
    getUnlinkedMentions: vi.fn().mockResolvedValue([]),
    exists: vi.fn().mockResolvedValue(false),
    openExternal: vi.fn().mockResolvedValue({ success: true }),
    revealInFinder: vi.fn().mockResolvedValue({ success: true }),
    getPropertyDefinitions: vi.fn().mockResolvedValue([]),
    getPropertyUsage: vi.fn().mockResolvedValue([]),
    listNotesWithProperty: vi.fn().mockResolvedValue([]),
    getCalendarPropertyNames: vi.fn().mockResolvedValue([]),
    createPropertyDefinition: vi.fn().mockResolvedValue({ success: true }),
    updatePropertyDefinition: vi.fn().mockResolvedValue({ success: true }),
    uploadAttachment: vi.fn().mockResolvedValue({ success: true }),
    listAttachments: vi.fn().mockResolvedValue([]),
    deleteAttachment: vi.fn().mockResolvedValue({ success: true }),
    getFolderConfig: vi.fn().mockResolvedValue({}),
    setFolderConfig: vi.fn().mockResolvedValue({ success: true }),
    getFolderTemplate: vi.fn().mockResolvedValue(null),
    exportPdf: vi.fn().mockResolvedValue({ success: true }),
    exportHtml: vi.fn().mockResolvedValue({ success: true }),
    getVersions: vi.fn().mockResolvedValue([]),
    getVersion: vi.fn().mockResolvedValue(null),
    restoreVersion: vi.fn().mockResolvedValue({ success: true }),
    deleteVersion: vi.fn().mockResolvedValue({ success: true }),
    getPositions: vi.fn().mockResolvedValue({ success: true, positions: {} }),
    getAllPositions: vi.fn().mockResolvedValue({ success: true, positions: {} }),
    reorder: vi.fn().mockResolvedValue({ success: true }),
    importFiles: vi.fn().mockResolvedValue({
      success: true,
      imported: 0,
      failed: 0,
      errors: [],
      importedFiles: []
    }),
    showImportDialog: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
    setLocalOnly: vi.fn().mockResolvedValue({ success: true, note: null }),
    getLocalOnlyCount: vi.fn().mockResolvedValue({ count: 0 }),
    ensurePropertyDefinition: vi.fn().mockResolvedValue({ success: true }),
    addPropertyOption: vi.fn().mockResolvedValue({ success: true }),
    addStatusOption: vi.fn().mockResolvedValue({ success: true }),
    removePropertyOption: vi.fn().mockResolvedValue({ success: true }),
    renamePropertyOption: vi.fn().mockResolvedValue({ success: true }),
    updateOptionColor: vi.fn().mockResolvedValue({ success: true }),
    deletePropertyDefinition: vi.fn().mockResolvedValue({ success: true })
  },

  // Properties API (unified for notes and journal)
  properties: {
    get: vi.fn().mockResolvedValue([]),
    set: vi.fn().mockResolvedValue({ success: true })
  },

  folderView: {
    getAvailableProperties: vi.fn().mockResolvedValue({ builtIn: [], properties: [] })
  },

  // Tasks API
  tasks: {
    create: vi.fn().mockResolvedValue({ success: true, task: null }),
    get: vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    list: vi.fn().mockResolvedValue({ tasks: [], total: 0, hasMore: false }),
    complete: vi.fn().mockResolvedValue({ success: true }),
    uncomplete: vi.fn().mockResolvedValue({ success: true }),
    archive: vi.fn().mockResolvedValue({ success: true }),
    unarchive: vi.fn().mockResolvedValue({ success: true }),
    move: vi.fn().mockResolvedValue({ success: true }),
    reorder: vi.fn().mockResolvedValue({ success: true }),
    duplicate: vi.fn().mockResolvedValue({ success: true }),
    getSubtasks: vi.fn().mockResolvedValue([]),
    convertToSubtask: vi.fn().mockResolvedValue({ success: true }),
    convertToTask: vi.fn().mockResolvedValue({ success: true }),
    createProject: vi.fn().mockResolvedValue({ success: true, project: null }),
    getProject: vi.fn().mockResolvedValue(null),
    updateProject: vi.fn().mockResolvedValue({ success: true }),
    deleteProject: vi.fn().mockResolvedValue({ success: true }),
    listProjects: vi.fn().mockResolvedValue({ projects: [] }),
    archiveProject: vi.fn().mockResolvedValue({ success: true }),
    reorderProjects: vi.fn().mockResolvedValue({ success: true }),
    linkProjectItem: vi.fn().mockResolvedValue({ success: true }),
    unlinkProjectItem: vi.fn().mockResolvedValue({ success: true }),
    listProjectLinks: vi.fn().mockResolvedValue([]),
    listForItem: vi.fn().mockResolvedValue([]),
    createStatus: vi.fn().mockResolvedValue({ success: true }),
    updateStatus: vi.fn().mockResolvedValue({ success: true }),
    deleteStatus: vi.fn().mockResolvedValue({ success: true }),
    reorderStatuses: vi.fn().mockResolvedValue({ success: true }),
    listStatuses: vi.fn().mockResolvedValue([]),
    getTags: vi.fn().mockResolvedValue([]),
    bulkComplete: vi.fn().mockResolvedValue({ success: true }),
    bulkDelete: vi.fn().mockResolvedValue({ success: true }),
    bulkMove: vi.fn().mockResolvedValue({ success: true }),
    bulkArchive: vi.fn().mockResolvedValue({ success: true }),
    getStats: vi.fn().mockResolvedValue({}),
    getToday: vi.fn().mockResolvedValue({ tasks: [], total: 0, hasMore: false }),
    getUpcoming: vi.fn().mockResolvedValue({ tasks: [], total: 0, hasMore: false }),
    getOverdue: vi.fn().mockResolvedValue({ tasks: [], total: 0, hasMore: false }),
    getLinkedTasks: vi.fn().mockResolvedValue([])
  },

  // Settings API
  settings: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue({ success: true }),
    getVoiceRecordingReadiness: vi.fn().mockResolvedValue({ ready: true }),
    openOsMicrophoneSettings: vi.fn().mockResolvedValue({ success: true }),
    getJournalSettings: vi.fn().mockResolvedValue({}),
    setJournalSettings: vi.fn().mockResolvedValue({ success: true }),
    getAISettings: vi.fn().mockResolvedValue({ enabled: false }),
    setAISettings: vi.fn().mockResolvedValue({ success: true }),
    getTabSettings: vi.fn().mockResolvedValue({}),
    setTabSettings: vi.fn().mockResolvedValue({ success: true }),
    getStartupThemeSync: vi.fn().mockReturnValue('system'),
    getCalloutTypes: vi.fn().mockResolvedValue([]),
    getCalendarGoogleSettings: vi.fn().mockResolvedValue({
      defaultTargetCalendarId: null,
      onboardingCompleted: true,
      promoteConfirmDismissed: false
    }),
    setCalendarGoogleSettings: vi.fn().mockResolvedValue({ success: true }),
    getCalendarSettings: vi.fn().mockResolvedValue({
      dayCellClickBehavior: 'journal',
      calendarPageClickOverride: 'calendar'
    }),
    setCalendarSettings: vi.fn().mockResolvedValue({ success: true })
  },

  // Inbox API
  inbox: {
    captureText: vi.fn().mockResolvedValue({ success: true }),
    captureLink: vi.fn().mockResolvedValue({ success: true }),
    previewLink: vi.fn().mockResolvedValue({ title: 'Example', domain: 'example.com' }),
    captureImage: vi.fn().mockResolvedValue({ success: true }),
    captureVoice: vi.fn().mockResolvedValue({ success: true }),
    captureClip: vi.fn().mockResolvedValue({ success: true }),
    capturePdf: vi.fn().mockResolvedValue({ success: true }),
    list: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    get: vi.fn().mockResolvedValue(null),
    update: vi.fn().mockResolvedValue({ success: true }),
    file: vi.fn().mockResolvedValue({ success: true }),
    getSuggestions: vi.fn().mockResolvedValue({ suggestions: [] }),
    trackSuggestion: vi.fn().mockResolvedValue({ success: true }),
    convertToNote: vi.fn().mockResolvedValue({ success: true }),
    convertToTask: vi.fn().mockResolvedValue({ success: true, taskId: null }),
    linkToNote: vi.fn().mockResolvedValue({ success: true }),
    addTag: vi.fn().mockResolvedValue({ success: true }),
    removeTag: vi.fn().mockResolvedValue({ success: true }),
    getTags: vi.fn().mockResolvedValue([]),
    archive: vi.fn().mockResolvedValue({ success: true }),
    snooze: vi.fn().mockResolvedValue({ success: true }),
    unsnooze: vi.fn().mockResolvedValue({ success: true }),
    getSnoozed: vi.fn().mockResolvedValue([]),
    markViewed: vi.fn().mockResolvedValue({ success: true }),
    bulkFile: vi.fn().mockResolvedValue({ success: true, processedCount: 0, errors: [] }),
    bulkArchive: vi.fn().mockResolvedValue({ success: true, processedCount: 0, errors: [] }),
    bulkTag: vi.fn().mockResolvedValue({ success: true, processedCount: 0, errors: [] }),
    bulkSnooze: vi.fn().mockResolvedValue({ success: true, processedCount: 0, errors: [] }),
    fileAllStale: vi.fn().mockResolvedValue({ success: true, processedCount: 0, errors: [] }),
    retryTranscription: vi.fn().mockResolvedValue({ success: true }),
    transcribeAudio: vi.fn().mockResolvedValue({ success: true, text: '' }),
    retryMetadata: vi.fn().mockResolvedValue({ success: true }),
    getStats: vi.fn().mockResolvedValue({ totalItems: 0 }),
    getJobs: vi.fn().mockResolvedValue({ jobs: [] }),
    getPatterns: vi
      .fn()
      .mockResolvedValue({ timeHeatmap: [], typeDistribution: [], topDomains: [], topTags: [] }),
    getStaleThreshold: vi.fn().mockResolvedValue(7),
    setStaleThreshold: vi.fn().mockResolvedValue({ success: true }),
    listArchived: vi.fn().mockResolvedValue({ items: [], total: 0, hasMore: false }),
    unarchive: vi.fn().mockResolvedValue({ success: true }),
    deletePermanent: vi.fn().mockResolvedValue({ success: true }),
    getFilingHistory: vi.fn().mockResolvedValue({ entries: [] }),
    undoFile: vi.fn().mockResolvedValue({ success: true }),
    undoArchive: vi.fn().mockResolvedValue({ success: true })
  },

  // Journal API
  journal: (() => {
    const getEntry = vi.fn().mockResolvedValue(null)
    const createEntry = vi.fn().mockResolvedValue({ success: true })
    const updateEntry = vi.fn().mockResolvedValue({ success: true })
    const deleteEntry = vi.fn().mockResolvedValue({ success: true })
    const getMonthEntries = vi.fn().mockResolvedValue([])

    return {
      get: getEntry,
      getEntry,
      create: createEntry,
      createEntry,
      update: updateEntry,
      updateEntry,
      delete: deleteEntry,
      deleteEntry,
      list: vi.fn().mockResolvedValue({ entries: [] }),
      getHeatmap: vi.fn().mockResolvedValue([]),
      getMonth: getMonthEntries,
      getMonthEntries,
      getSameDayEntries: vi.fn().mockResolvedValue([])
    }
  })(),

  // Reminders API
  reminders: {
    create: vi.fn().mockResolvedValue({ success: true }),
    update: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    list: vi.fn().mockResolvedValue([]),
    snooze: vi.fn().mockResolvedValue({ success: true }),
    dismiss: vi.fn().mockResolvedValue({ success: true })
  },

  // Bookmarks API
  bookmarks: {
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    toggle: vi.fn().mockResolvedValue({ success: true }),
    reorder: vi.fn().mockResolvedValue({ success: true })
  },

  // Tags API
  tags: {
    list: vi.fn().mockResolvedValue([]),
    update: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    rename: vi.fn().mockResolvedValue({ success: true })
  },

  // Sync Auth API
  syncAuth: {
    requestOtp: vi.fn().mockResolvedValue({ success: true }),
    verifyOtp: vi.fn().mockResolvedValue({ success: true }),
    resendOtp: vi.fn().mockResolvedValue({ success: true })
  },

  // Sync Setup API
  syncSetup: {
    setupFirstDevice: vi.fn().mockResolvedValue({ success: true }),
    confirmRecoveryPhrase: vi.fn().mockResolvedValue({ success: true })
  },

  // Saved Filters API
  savedFilters: {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue({ success: true }),
    update: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    reorder: vi.fn().mockResolvedValue({ success: true })
  },

  // Agent Chat API
  agent: {
    listConversations: vi.fn().mockResolvedValue([]),
    createConversation: vi.fn().mockResolvedValue(null),
    loadConversation: vi.fn().mockResolvedValue({ conversation: null, messages: [] }),
    sendTurn: vi.fn().mockResolvedValue({ ok: true }),
    cancelTurn: vi.fn().mockResolvedValue({ ok: true }),
    clearMemory: vi.fn().mockResolvedValue({ ok: true }),
    approveTool: vi.fn().mockResolvedValue({ ok: true }),
    editTrustList: vi.fn().mockResolvedValue(null),
    getBackendStatuses: vi.fn().mockResolvedValue({
      claude_cli: {
        backend: 'claude_cli',
        available: false,
        reason: 'missing_binary',
        detail: null,
        version: null,
        minimumRequired: '2.1.0'
      },
      codex_cli: {
        backend: 'codex_cli',
        available: false,
        reason: 'missing_binary',
        detail: null,
        version: null,
        minimumRequired: '0.130.0'
      },
      antigravity_cli: {
        backend: 'antigravity_cli',
        available: false,
        reason: 'missing_binary',
        detail: null,
        version: null,
        minimumRequired: '1.2.7'
      },
      local_openai_compatible: {
        backend: 'local_openai_compatible',
        available: true,
        reason: null,
        detail: null
      }
    }),
    listBackendModels: vi.fn().mockImplementation(async ({ backend }) => ({
      backend,
      supportsCustomModel: true,
      models:
        backend === 'claude_cli'
          ? [
              { id: 'sonnet', label: 'Sonnet' },
              { id: 'opus', label: 'Opus' }
            ]
          : [
              { id: 'gpt-5.5', label: 'GPT-5.5' },
              { id: 'gpt-5.4', label: 'GPT-5.4' },
              { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }
            ]
    })),
    getLocalProviderSettings: vi.fn().mockResolvedValue({
      preset: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
      apiKeyConfigured: false,
      allowNonLoopback: false
    }),
    setLocalProviderSettings: vi.fn().mockResolvedValue({
      preset: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
      apiKeyConfigured: false,
      allowNonLoopback: false
    }),
    listLocalModels: vi.fn().mockResolvedValue({ models: [] }),
    testLocalProvider: vi.fn().mockResolvedValue({
      connected: false,
      modelAvailable: false,
      streamingSupported: false,
      toolCallingSupported: false,
      toolContinuationSupported: false,
      toolsEnabled: false,
      detail: null
    }),
    probeLocalProvider: vi.fn().mockResolvedValue({
      connected: false,
      modelAvailable: false,
      streamingSupported: false,
      toolCallingSupported: false,
      toolContinuationSupported: false,
      toolsEnabled: false,
      detail: null
    }),
    acceptDisclosure: vi.fn().mockResolvedValue({ accepted: true }),
    getDisclosureState: vi.fn().mockResolvedValue({ accepted: false }),
    getWindowId: vi.fn().mockResolvedValue({ windowId: '1' }),
    onEvent: vi.fn().mockReturnValue(() => {})
  },

  // Telemetry API
  telemetry: {
    track: vi.fn().mockResolvedValue({ success: true }),
    flush: vi.fn().mockResolvedValue({ success: true }),
    getSettings: vi.fn().mockResolvedValue({ enabled: false }),
    setEnabled: vi.fn().mockResolvedValue({ success: true })
  },

  // Event subscriptions (return unsubscribe function)
  onVaultStatusChanged: vi.fn().mockReturnValue(() => {}),
  onVaultIndexProgress: vi.fn().mockReturnValue(() => {}),
  onTagsProgress: vi.fn().mockReturnValue(() => {}),
  onVaultLocksChanged: vi.fn().mockReturnValue(() => {}),
  onVaultLockExternalEditRestored: vi.fn().mockReturnValue(() => {}),
  onVaultError: vi.fn().mockReturnValue(() => {}),
  onVaultListChanged: vi.fn().mockReturnValue(() => {}),
  onVaultConfigChanged: vi.fn().mockReturnValue(() => {}),
  onVaultIndexRecovered: vi.fn().mockReturnValue(() => {}),
  onNoteCreated: vi.fn().mockReturnValue(() => {}),
  onNoteUpdated: vi.fn().mockReturnValue(() => {}),
  onNoteDeleted: vi.fn().mockReturnValue(() => {}),
  onNoteRenamed: vi.fn().mockReturnValue(() => {}),
  onLinksChanged: vi.fn().mockReturnValue(() => {}),
  onNoteMoved: vi.fn().mockReturnValue(() => {}),
  onCanvasCreated: vi.fn().mockReturnValue(() => {}),
  onCanvasUpdated: vi.fn().mockReturnValue(() => {}),
  onCanvasDeleted: vi.fn().mockReturnValue(() => {}),
  onTagsChanged: vi.fn().mockReturnValue(() => {}),
  onTaskCreated: vi.fn().mockReturnValue(() => {}),
  onTaskUpdated: vi.fn().mockReturnValue(() => {}),
  onTaskDeleted: vi.fn().mockReturnValue(() => {}),
  onTaskCompleted: vi.fn().mockReturnValue(() => {}),
  onTaskMoved: vi.fn().mockReturnValue(() => {}),
  onTaskActivityCreated: vi.fn().mockReturnValue(() => {}),
  onProjectCreated: vi.fn().mockReturnValue(() => {}),
  onProjectUpdated: vi.fn().mockReturnValue(() => {}),
  onProjectDeleted: vi.fn().mockReturnValue(() => {}),
  onSettingsChanged: vi.fn().mockReturnValue(() => {}),
  onCalendarChanged: vi.fn().mockReturnValue(() => {}),
  onJournalEntryCreated: vi.fn().mockReturnValue(() => {}),
  onJournalEntryUpdated: vi.fn().mockReturnValue(() => {}),
  onJournalEntryDeleted: vi.fn().mockReturnValue(() => {}),
  onJournalExternalChange: vi.fn().mockReturnValue(() => {}),
  onJournalEventsDropped: vi.fn().mockReturnValue(() => {}),
  onMenuCommand: vi.fn().mockReturnValue(() => {}),
  onReadwiseStatusChanged: vi.fn().mockReturnValue(() => {}),
  onReminderDue: vi.fn().mockReturnValue(() => {}),
  onReminderCreated: vi.fn().mockReturnValue(() => {}),
  onReminderUpdated: vi.fn().mockReturnValue(() => {}),
  onReminderDeleted: vi.fn().mockReturnValue(() => {}),
  onReminderDismissed: vi.fn().mockReturnValue(() => {}),
  onReminderSnoozed: vi.fn().mockReturnValue(() => {}),
  onReminderClicked: vi.fn().mockReturnValue(() => {}),
  onInboxOpenItem: vi.fn().mockReturnValue(() => {}),
  sticky: {
    onOpenTargetRequested: vi.fn().mockReturnValue(() => {}),
    onDraftsChanged: vi.fn().mockReturnValue(() => {})
  },
  onUpdaterStateChanged: vi.fn().mockReturnValue(() => {}),
  onCrdtWriteBackFailed: vi.fn().mockReturnValue(() => {})
})

if (typeof window === 'undefined') {
  throw new Error('setup-dom requires a DOM-like environment.')
}

const windowTarget = window as Window & {
  api?: unknown
  electron?: unknown
}

Object.defineProperty(windowTarget, 'api', {
  value: createMockApi(),
  writable: true
})

Object.defineProperty(windowTarget, 'electron', {
  value: {
    ipcRenderer: {
      send: vi.fn(),
      invoke: vi.fn(),
      on: vi.fn().mockReturnValue(() => {}),
      removeListener: vi.fn()
    }
  },
  writable: true
})

// Export for test customization
export { createMockApi }

// ============================================================================
// Mock ResizeObserver
// ============================================================================

class MockResizeObserver {
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
}

globalThis.ResizeObserver = MockResizeObserver

// ============================================================================
// Mock editor geometry APIs
// ============================================================================

const emptyClientRect = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  toJSON: () => ({})
}

const emptyClientRects = {
  length: 0,
  item: () => null,
  [Symbol.iterator]: () => [][Symbol.iterator]()
} as DOMRectList

if (!document.elementFromPoint) {
  document.elementFromPoint = () => document.body
}

if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => emptyClientRect
}

if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => emptyClientRects
}

if (!HTMLElement.prototype.getBoundingClientRect) {
  HTMLElement.prototype.getBoundingClientRect = () => emptyClientRect
}

if (!HTMLElement.prototype.getClientRects) {
  HTMLElement.prototype.getClientRects = () => emptyClientRects
}

if (typeof Text !== 'undefined') {
  const textPrototype = Text.prototype as Text & {
    getBoundingClientRect?: () => DOMRect
    getClientRects?: () => DOMRectList
  }
  if (!textPrototype.getBoundingClientRect) {
    textPrototype.getBoundingClientRect = () => emptyClientRect
  }
  if (!textPrototype.getClientRects) {
    textPrototype.getClientRects = () => emptyClientRects
  }
}

// ============================================================================
// Mock IntersectionObserver
// ============================================================================

class MockIntersectionObserver {
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
  root = null
  rootMargin = ''
  thresholds = []
}

globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver

// ============================================================================
// Window focus
// ============================================================================

// jsdom answers `hasFocus()` from whether an element is focused, so it reads false in the middle
// of a focus move between two elements. A browser answers whether the window has focus, which is
// what `isWindowBlur` (lib/inline-rename-focus) reads: tests run in a focused app window, and a
// test of a deactivated window mocks this.
Object.defineProperty(document, 'hasFocus', {
  configurable: true,
  writable: true,
  value: () => true
})

// ============================================================================
// Mock matchMedia
// ============================================================================

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  }))
})
