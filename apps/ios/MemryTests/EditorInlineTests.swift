//
//  EditorInlineTests.swift
//  The `[[` and `@` triggers, their menus, and the text-to-core offsets the
//  keyboard toolbar writes with.
//

import Foundation
import MemryCore
import Synchronization
import Testing
import UIKit

@testable import Memry

@Suite("Editor inline triggers")
struct InlineTriggerTests {

    @Test func an_open_wiki_link_is_the_text_between_the_brackets() {
        // "see [[Du]]" with the caret after "Du".
        let trigger = InlineTrigger.active(in: "see [[Du]]", caret: 8)
        #expect(trigger == .wiki(range: NSRange(location: 4, length: 6), query: "Du"))
    }

    @Test func a_half_typed_closer_is_not_part_of_the_query() {
        // "[[Du]]" with the caret between the two closing brackets (#4154).
        let trigger = InlineTrigger.active(in: "[[Du]]", caret: 5)
        #expect(trigger == .wiki(range: NSRange(location: 0, length: 6), query: "Du"))
    }

    @Test func a_closed_wiki_link_is_not_a_trigger() {
        #expect(InlineTrigger.active(in: "[[Dune]] and", caret: 12) == nil)
    }

    @Test func a_mention_needs_a_space_or_the_start_before_the_at() {
        #expect(InlineTrigger.active(in: "@tom", caret: 4) == .mention(range: NSRange(location: 0, length: 4), query: "tom"))
        #expect(InlineTrigger.active(in: "hi @to", caret: 6) == .mention(range: NSRange(location: 3, length: 3), query: "to"))
        #expect(InlineTrigger.active(in: "a@b.c", caret: 5) == nil, "an address is not a mention")
    }

    @Test func a_typed_wiki_link_is_found_with_its_alias() {
        let matches = WikiLinkText.matches(in: "read [[Dune|the book]] and [[Emma]]")
        #expect(matches.map(\.target) == ["Dune", "Emma"])
        #expect(matches.map(\.alias) == ["the book", ""])
        #expect(matches[0].range == NSRange(location: 5, length: 17))
    }

    @Test func only_a_link_touching_the_typed_change_is_new() {
        #expect(WikiLinkText.typed(in: "a [[x]]", since: "a ").map(\.target) == ["x"])
        #expect(WikiLinkText.typed(in: "a [[x]] b", since: "a [[x]]").isEmpty, "typing after a link does not re-convert it")
        #expect(WikiLinkText.typed(in: "[[x]] and [[y]]", since: "[[x]] and [[y").map(\.target) == ["y"])
        #expect(WikiLinkText.typed(in: "[[x]]", since: "[[x]]").isEmpty)
        #expect(WikiLinkText.typed(in: "[[x]]", since: "[[x] ]]").map(\.target) == ["x"], "a deletion inside forms it")
    }

    @MainActor
    @Test func no_menu_trigger_opens_in_a_code_block() {
        let editor = RecordingEditor()
        let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
        let session = model.session
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let code = Block(id: "c", kind: "codeBlock", depth: 0, props: [], inline: [])
        let field = BlockField(block: code, session: session, style: style, alignment: .natural)
        session.linkNotes = [note("Dune")]
        session.tags = ["work"]
        session.focusChanged(to: field)
        for text in ["[[Du", "@", "/", "#wo"] {
            field.textView.text = ""
            field.typeKeys(text)
            #expect(session.trigger == nil, "\(text) stays literal in code")
            #expect(session.tagTrigger == nil)
        }
    }
}

@Suite("Editor suggestion menus")
@MainActor
struct EditorSuggestionTests {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
        return calendar
    }

    @Test func the_wiki_menu_offers_a_create_row_when_nothing_matches_exactly() {
        let items = EditorSuggestions.wiki(query: "Du", notes: ["Dune", "Emma", "Dubai"].map(note))
        #expect(items.map(\.kind) == [
            .note(title: "Dune", alias: ""), .note(title: "Dubai", alias: ""), .create(title: "Du", alias: ""),
        ])
        let exact = EditorSuggestions.wiki(query: "dune", notes: [note("Dune")])
        #expect(!exact.contains { if case .create = $0.kind { true } else { false } })
    }

    @Test func the_mention_menu_leads_with_the_date_and_remind_rows() {
        let now = calendar.date(from: DateComponents(year: 2026, month: 9, day: 22, hour: 12)) ?? .now
        let items = EditorSuggestions.mention(query: "tomorrow", titles: ["Tomorrow plans"], now: now, calendar: calendar)
        #expect(items.map(\.id) == ["date", "remind", "note:Tomorrow plans"])
        guard case let .date(value) = items[0].kind, case let .date(remind) = items[1].kind else {
            Issue.record("expected two date rows")
            return
        }
        #expect(value.dateISO == "2026-09-23T09:00:00.000Z")
        #expect(value.hasTime == false && value.remind == "none")
        #expect(remind.remind == "at")
    }

    @Test func a_passed_reminder_moves_to_tomorrow_morning() {
        let now = calendar.date(from: DateComponents(year: 2026, month: 9, day: 22, hour: 12)) ?? .now
        let items = EditorSuggestions.mention(query: "", titles: [], now: now, calendar: calendar)
        guard case let .date(remind) = items.first(where: { $0.id == "remind" })?.kind else {
            Issue.record("expected a remind row")
            return
        }
        #expect(remind.dateISO == "2026-09-23T09:00:00.000Z")
    }

    @Test func a_query_that_is_not_a_date_lists_only_notes() {
        let items = EditorSuggestions.mention(query: "meeting", titles: ["Meeting notes"], now: .now)
        #expect(items.map(\.id) == ["note:Meeting notes"])
    }

    @Test func async_wiki_candidates_ignore_stale_out_of_order_results() async throws {
        let editor = RecordingEditor()
        let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
        let session = model.session
        session.model = model
        let (firstGate, releaseFirst) = AsyncStream<Void>.makeStream()
        let queries = Mutex<[String]>([])
        session.wikiCandidates = { query, _ in
            queries.withLock { $0.append(query) }
            if query == "D" {
                for await _ in firstGate { break }
                return WikiLinkCandidates(
                    candidates: [WikiLinkCandidate(noteId: "stale", title: "Stale", matchedName: nil, linkTarget: "Stale", folder: nil)],
                    exact: false
                )
            }
            return WikiLinkCandidates(
                candidates: [WikiLinkCandidate(noteId: "fresh", title: "Dune", matchedName: nil, linkTarget: "Dune", folder: nil)],
                exact: true
            )
        }
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let block = Block(id: "p1", kind: "paragraph", depth: 0, props: [], inline: [])
        let field = BlockField(block: block, session: session, style: style, alignment: .natural)
        session.focusChanged(to: field)

        field.typeKeys("[[D")
        field.typeKeys("u")
        for _ in 0..<50 where session.suggestions.isEmpty {
            try? await Task.sleep(for: .milliseconds(5))
        }
        #expect(session.suggestions.map(\.id) == ["note:fresh"])

        releaseFirst.yield()
        try? await Task.sleep(for: .milliseconds(20))
        #expect(session.suggestions.map(\.id) == ["note:fresh"], "stale earlier response must not overwrite newer suggestions")
    }

    @Test func return_after_typing_reloads_once_not_twice() async {
        let editor = RecordingEditor()
        let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
        let session = model.session
        session.model = model
        var reloads = 0
        session.reload = { reloads += 1 }
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let block = Block(id: "p1", kind: "paragraph", depth: 0, props: [], inline: [
            InlineRun(text: "hello", marks: [], markAttrs: [:], target: nil)
        ])
        let field = BlockField(block: block, session: session, style: style, alignment: .natural)
        field.render()
        session.focusChanged(to: field)
        field.textView.text = "hello world"
        field.textView.selectedRange = NSRange(location: 11, length: 0)
        field.dirty = true

        session.returnPressed(field)
        await session.tail?.value
        #expect(reloads == 1, "typing + Return must reload once after commit+split, not twice")
    }

    @Test func creating_note_from_wiki_suggestion_refreshes_vault_titles() async {
        let existing = note("Alpha")
        let reader = MutableListReader(notes: [existing])
        let readModel = NoteReadViewModel(
            route: NoteRoute(id: existing.id),
            reader: reader,
            initialNotes: [existing]
        )
        await readModel.loadIfNeeded()
        #expect(readModel.titleExists?("NewNote") == false)

        let editor = RecordingEditor()
        let writer = CreatingNoteWriter { title in
            let created = NoteSummary(
                id: "created-\(title)",
                title: title,
                folderPath: nil,
                emoji: nil,
                iconColor: nil,
                createdAt: nil,
                modifiedAt: nil,
                aliases: []
            )
            reader.append(created)
            return created.id
        }
        let editorModel = NoteEditorViewModel(noteId: existing.id, editor: editor, notes: writer)
        let session = editorModel.session
        session.model = editorModel
        session.linkNotes = readModel.vaultNotes
        session.reload = { await readModel.reload() }
        session.reloadVault = { await readModel.reload(refreshVault: true) }

        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: readModel.titleExists)
        let block = Block(id: "p1", kind: "paragraph", depth: 0, props: [], inline: [])
        let field = BlockField(block: block, session: session, style: style, alignment: .natural)
        field.render()
        session.focusChanged(to: field)
        field.typeKeys("[[NewNote")
        guard let createRow = session.suggestions.first(where: {
            if case .create("NewNote", _) = $0.kind { return true }
            return false
        }) else {
            Issue.record("expected Create suggestion for [[NewNote")
            return
        }
        session.choose(createRow)
        await session.tail?.value

        #expect(readModel.titleExists?("NewNote") == true, "creating via [[NewNote must refresh vaultTitles so link renders resolved")
        #expect(readModel.vaultNotes.contains { $0.title == "NewNote" })
    }
}

private final class MutableListReader: NotesReading, @unchecked Sendable {
    private let notes: Mutex<[NoteSummary]>

    init(notes: [NoteSummary]) {
        self.notes = Mutex(notes)
    }

    func append(_ note: NoteSummary) {
        notes.withLock { $0.append(note) }
    }

    func folders() async throws -> [FolderSummary] { [] }
    func list() async throws -> [NoteSummary] { notes.withLock { $0 } }
    func read(id: String) async throws -> NoteDetail? {
        guard let summary = notes.withLock({ $0.first { $0.id == id } }) else { return nil }
        return NoteDetail(summary: summary, body: NoteBody(text: "", present: true))
    }
    func metadata(id: String) async throws -> NoteMetadata? { nil }
    func resolveWikiTarget(_ target: String) async throws -> NoteLinkTarget? { nil }
    func blocks(id: String) async throws -> [Block]? { [] }
    func table(id: String, blockId: String) async throws -> TableContent? { nil }
    func attachments(id: String) async throws -> [CachedAttachment] { [] }
    func linkedTasks(noteId: String) async throws -> [LinkedTask] { [] }
    func comments(id: String) async throws -> [ReviewComment] { [] }
    func task(id: String) async throws -> TaskCard? { nil }
    func templates() async throws -> [TemplateSummary] { [] }
    func reminders(noteId: String) async throws -> [ReminderSummary] { [] }
    func tags() async throws -> [TagSummary] { [] }
    func notesTagged(_ tag: String) async throws -> [NoteSummary] { [] }
    func attachmentForBlock(id: String, url: String) async throws -> BlockAttachment { .unknown }
    func file(id: String) async throws -> NoteFile? { nil }
}

private final class CreatingNoteWriter: NotesWriting, @unchecked Sendable {
    private let onCreate: @Sendable (String) -> String

    init(onCreate: @escaping @Sendable (String) -> String) {
        self.onCreate = onCreate
    }

    func create(title: String, folderPath: String?) async throws -> String { onCreate(title) }
    func rename(id: String, title: String) async throws {}
    func move(id: String, folderPath: String?) async throws {}
    func delete(id: String) async throws {}
    func createFolder(path: String) async throws {}
    func setFolderIcon(path: String, icon: String?, iconColor: String?) async throws {}
    func renameFolder(path: String, newName: String) async throws {}
    func moveFolder(path: String, newParent: String?) async throws {}
    func deleteFolder(path: String) async throws {}
}

@Suite("Editor text offsets")
@MainActor
struct BlockTextTests {
    private func run(_ text: String, _ marks: [String] = [], _ attrs: [String: String] = [:]) -> InlineRun {
        InlineRun(text: text, marks: marks, markAttrs: attrs, target: nil)
    }

    @Test func a_node_is_one_placeholder_and_zero_core_bytes() {
        let runs = [run("see "), run("", ["wikiLink"], ["wikiLink.target": "Dune"]), run(" later", ["bold"])]
        #expect(BlockText.shown(runs) == "see \u{FFFC} later")

        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let text = BlockText.attributed(runs, style: style)
        #expect(text.string == "see \u{FFFC} later")
        #expect(BlockText.coreOffset(in: text, utf16: 5) == 4, "the node takes no bytes")
        #expect(BlockText.coreOffset(in: text, utf16: 11) == 10)
    }

    @Test func offsets_are_utf8_bytes() {
        let text = NSAttributedString(string: "çay ☕️ x")
        #expect(BlockText.coreOffset(in: text, utf16: 4) == 5)
        #expect(BlockText.coreOffset(in: text, utf16: (text.string as NSString).length) == "çay ☕️ x".utf8.count)
    }
}

/// Records every edit it is asked to make.
private final class RecordingEditor: BlockEditing, @unchecked Sendable {
    let edits = Mutex<[BlockEdit]>([])

    func edit(noteId: String, _ edit: BlockEdit) async throws -> Bool {
        edits.withLock { $0.append(edit) }
        return true
    }

    var all: [BlockEdit] { edits.withLock { $0 } }
}

/// Records edits, holding every edit after the first until `release`.
private final class GatedEditor: BlockEditing, @unchecked Sendable {
    private let gate = AsyncStream<Void>.makeStream()
    private let count = Mutex(0)

    func edit(noteId: String, _ edit: BlockEdit) async throws -> Bool {
        if count.withLock({ $0 += 1; return $0 }) > 1 {
            for await _ in gate.stream { break }
        }
        return true
    }

    func release() { gate.continuation.yield() }
}

extension KeyWindowSuites {
    /// A block's typing is committed as the change from the text it started
    /// from, so a peer's edit that merged underneath survives the commit.
    @Suite("Editor commit from base")
    @MainActor
    struct EditorCommitBaseTests {
        private func paragraph(_ text: String) -> Block {
            Block(
                id: "a", kind: "paragraph", depth: 0, props: [],
                inline: [InlineRun(text: text, marks: [], markAttrs: [:], target: nil)]
            )
        }

        @Test func a_commit_over_a_moved_block_sends_replace_text_with_its_base() async {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)

            await model.commit("hello brave world", for: "a", base: "hello world")

            #expect(editor.all == [.replaceText(blockId: "a", text: "hello brave world", base: "hello world")])
        }

        @Test func typing_nothing_over_a_moved_block_writes_nothing() async {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)

            await model.commit("hello world", for: "a", base: "hello world")

            #expect(editor.all.isEmpty, "writing the stale text would delete the peer's edit")
        }

        @Test func a_dirty_field_commits_against_the_text_it_was_drawn_with() async {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
            let session = model.session
            session.model = model
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("hello world"), session: session, style: style, alignment: .natural)
            field.render()
            #expect(field.base == "hello world")

            // The user types; a peer's "!" merges and the block moves on under
            // the text view, which is not redrawn over unsaved typing.
            field.textView.text = "hello brave world"
            field.dirty = true
            field.block = paragraph("hello world!")

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                session.commit(field)
            }

            #expect(editor.all == [.replaceText(blockId: "a", text: "hello brave world", base: "hello world")])
            #expect(field.base == "hello brave world", "the next commit starts from what this one sent")
        }

        /// #2669: typing in a block reaches other devices without waiting for
        /// the next foreground: its commit schedules a sync pass after the write.
        @Test func a_typed_commit_schedules_a_sync_pass_after_the_write() async {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
            let session = model.session
            session.model = model
            var editsAtSync: [[BlockEdit]] = []
            session.requestSync = { editsAtSync.append(editor.all) }
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("hello"), session: session, style: style, alignment: .natural)
            field.render()
            field.textView.text = "hello world"
            field.dirty = true

            await commit(session, field)

            #expect(editsAtSync == [[.replaceText(blockId: "a", text: "hello world", base: "hello")]])
        }

        /// #2820: leaving the app does not end editing, so a kill from the app
        /// switcher lost the focused block's typing. Resigning active commits it.
        @Test(.timeLimit(.minutes(1))) func leaving_the_app_commits_the_focused_blocks_typing() async {
            let editor = RecordingEditor()
            let notifications = NotificationCenter()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor, notifications: notifications)
            let session = model.session
            session.model = model
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("hello"), session: session, style: style, alignment: .natural)
            field.render()
            session.focusChanged(to: field)
            field.textView.text = "hello world"
            field.dirty = true

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                notifications.post(name: UIApplication.willResignActiveNotification, object: nil)
            }

            #expect(editor.all == [.replaceText(blockId: "a", text: "hello world", base: "hello")])
            #expect(!field.dirty)
        }

        /// #5820: an iPad window resigning while others stay active posts only
        /// its scene's notification, which commits the focused block's typing.
        @Test(.timeLimit(.minutes(1))) func its_window_resigning_commits_the_focused_blocks_typing() async throws {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
            // A private center: the app-wide one reaches every suite's editors.
            let center = NotificationCenter()
            let session = EditorSession(notifications: center)
            session.model = model
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("hello"), session: session, style: style, alignment: .natural)
            field.render()
            let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene))
            window.addSubview(field.textView)
            defer { window.isHidden = true }
            session.focusChanged(to: field)
            field.textView.text = "hello world"
            field.dirty = true

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                center.post(name: UIScene.willDeactivateNotification, object: window.windowScene)
            }

            #expect(editor.all == [.replaceText(blockId: "a", text: "hello world", base: "hello")])
            #expect(!field.dirty)
        }

        /// #2820: a second resign while the first's write is in flight holds its
        /// own background task, and the first write landing does not end it.
        @Test(.timeLimit(.minutes(1))) func a_later_resigns_write_stays_protected_when_an_earlier_one_lands() async {
            let editor = GatedEditor()
            let notifications = NotificationCenter()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor, notifications: notifications)
            let session = model.session
            session.model = model
            var next = 0
            var ended: [UIBackgroundTaskIdentifier] = []
            session.beginBackgroundTask = { _ in
                next += 1
                return UIBackgroundTaskIdentifier(rawValue: next)
            }
            let changes = Changes()
            session.endBackgroundTask = { ended.append($0); changes.changed() }
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("hello"), session: session, style: style, alignment: .natural)
            field.render()
            session.focusChanged(to: field)
            let first = UIBackgroundTaskIdentifier(rawValue: 1)
            let second = UIBackgroundTaskIdentifier(rawValue: 2)

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                field.textView.text = "hello world"
                field.dirty = true
                notifications.post(name: UIApplication.willResignActiveNotification, object: nil)
                field.textView.text = "hello world!"
                field.dirty = true
                notifications.post(name: UIApplication.willResignActiveNotification, object: nil)
            }
            await changes.until { !ended.isEmpty }

            #expect(ended == [first])

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                editor.release()
            }
            await changes.until { ended.count > 1 }

            #expect(ended == [first, second])
        }

        /// #4506: a page torn down (a split view swapping notes, Back, a
        /// size-class re-host) can free its model before its focused block
        /// resigns. The keyboard toolbar keeps the session alive, the model goes.
        @Test(.timeLimit(.minutes(1))) func typing_lands_when_the_page_frees_its_model_before_the_block_resigns() async {
            let editor = RecordingEditor()
            var model: NoteEditorViewModel? = NoteEditorViewModel(noteId: "note-1", editor: editor)
            let session = model!.session
            session.model = model
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("hello"), session: session, style: style, alignment: .natural)
            field.render()
            session.focusChanged(to: field)
            field.textView.text = "hello world"
            field.textViewDidChange(field.textView)

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                model = nil
                field.textViewDidEndEditing(field.textView)
            }

            #expect(editor.all == [.replaceText(blockId: "a", text: "hello world", base: "hello")])
        }

        /// #4506: the dismantle commit (#4346) of a page whose model and session
        /// are both gone still writes, and nothing outlives the write.
        @Test(.timeLimit(.minutes(1))) func a_block_dismantled_after_its_page_is_freed_still_writes_its_typing() async {
            let editor = RecordingEditor()
            var model: NoteEditorViewModel? = NoteEditorViewModel(noteId: "note-1", editor: editor)
            weak var freed = model
            model?.session.model = model
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("hello"), session: model!.session, style: style, alignment: .natural)
            field.render()
            field.textView.text = "hello world"
            field.textViewDidChange(field.textView)

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                model?.session.reload = { done.resume() }
                model = nil
                EditableBlockView.dismantleUIView(field.textView, coordinator: field)
            }
            for _ in 0..<50 { await Task.yield() }

            #expect(editor.all == [.replaceText(blockId: "a", text: "hello world", base: "hello")])
            #expect(freed == nil, "the page's model is released once its writes land")
        }

        private func commit(_ session: EditorSession, _ field: BlockField) async {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                session.commit(field)
            }
        }

        /// The trace: commit #1 turns `[[x]]` into a link; the user types on
        /// before the page reloads; commit #2 must not convert `[[x]]` again at
        /// offsets that now cover the typed text.
        @Test func a_converted_link_is_not_converted_again_by_the_next_commit() async {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
            let session = model.session
            session.model = model
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("a "), session: session, style: style, alignment: .natural)
            field.render()

            field.textView.text = "a [[x]]"
            field.dirty = true
            await commit(session, field)

            let converted = editor.all.filter { if case .insertInline = $0 { true } else { false } }
            #expect(converted == [.insertInline(blockId: "a", start: 2, end: 7, kind: "wikiLink", text: "", attrs: ["target": "x", "alias": ""])])
            #expect(field.textView.text == "a \u{FFFC}", "the literal link is drawn as its chip at once")
            #expect(field.base == "a \u{FFFC}")

            // Typed before the reload: the block is still the stale "a ".
            field.textView.textStorage.append(NSAttributedString(string: " b"))
            field.dirty = true
            await commit(session, field)

            let after = editor.all.filter { if case .insertInline = $0 { true } else { false } }
            #expect(after.count == 1, "the second commit converts nothing")
            #expect(editor.all.last == .replaceText(blockId: "a", text: "a \u{FFFC} b", base: "a \u{FFFC}"))
        }

        @Test func choosing_a_wiki_row_links_the_row_not_the_typed_query() async {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
            let session = model.session
            session.model = model
            session.linkNotes = [note("Dune")]
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let field = BlockField(block: paragraph("a "), session: session, style: style, alignment: .natural)
            field.render()
            session.focusChanged(to: field)
            field.textView.selectedRange = NSRange(location: 2, length: 0)
            field.typeKeys("[[Du")
            #expect(field.textView.text == "a [[Du]]")

            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                session.reload = { done.resume() }
                session.choose(session.suggestions[0])
            }

            let links = editor.all.filter { if case .insertInline = $0 { true } else { false } }
            #expect(links == [.insertInline(blockId: "a", start: 2, end: 2, kind: "wikiLink", text: "", attrs: ["target": "Dune", "alias": ""])])
        }

        @Test func a_code_block_keeps_a_typed_link_literal() async {
            let editor = RecordingEditor()
            let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
            let session = model.session
            session.model = model
            let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
            let code = Block(id: "a", kind: "codeBlock", depth: 0, props: [], inline: [])
            let field = BlockField(block: code, session: session, style: style, alignment: .natural)
            field.render()
            field.textView.text = "[[x]]"
            field.dirty = true
            await commit(session, field)
            #expect(!editor.all.contains { if case .insertInline = $0 { true } else { false } })
            #expect(field.textView.text == "[[x]]")
        }
    }
}

@Suite("Date mention editing")
@MainActor
struct DateMentionEditTests {
    private let anchor = "dm_1"

    /// "on <date> ok", the date a reminder.
    private func block() -> Block {
        let date = InlineRun(
            text: "", marks: ["dateMention"],
            markAttrs: [
                "dateMention.anchorId": anchor,
                "dateMention.dateISO": "2099-03-04T09:00:00.000Z",
                "dateMention.hasTime": "false",
                "dateMention.remind": "at",
            ],
            target: nil
        )
        return Block(
            id: "b", kind: "paragraph", depth: 0, props: [],
            inline: [InlineRun(text: "on ", marks: [], markAttrs: [:], target: nil), date,
                     InlineRun(text: " ok", marks: [], markAttrs: [:], target: nil)]
        )
    }

    private func open(_ edit: DateMentionEdit) async -> RecordingEditor {
        let editor = RecordingEditor()
        let model = NoteEditorViewModel(noteId: "note-1", editor: editor)
        let session = model.session
        session.model = model
        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let field = BlockField(block: block(), session: session, style: style, alignment: .natural)
        field.render()
        guard let range = field.dateChipRange(anchorId: anchor),
              let chip = field.textView.textStorage.attribute(.memryDate, at: range.location, effectiveRange: nil)
                as? DateMentionChip
        else {
            Issue.record("the chip carries no date")
            return editor
        }
        session.requestDateEdit(chip, in: field)
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            session.reload = { done.resume() }
            session.applyDateEdit(edit)
        }
        #expect(session.dateEdit == nil)
        return editor
    }

    @Test func a_reminder_turned_into_a_plain_date_keeps_its_anchor() async {
        var value = DateMentionValue(dateISO: "2099-03-05T14:30:00.000Z", hasTime: true)
        value.remind = "none"
        let editor = await open(.update(value))
        #expect(editor.all == [
            .replaceText(blockId: "b", text: "on   ok", base: "on \u{FFFC} ok"),
            .insertInline(
                blockId: "b", start: 3, end: 4, kind: "dateMention", text: "",
                attrs: value.attrs(anchorId: anchor)
            ),
        ])
    }

    @Test func converting_leaves_the_absolute_date_as_text() async {
        let editor = await open(.convertToText)
        guard case let .replaceText(_, text, _) = editor.all.first else {
            Issue.record("no text write")
            return
        }
        #expect(text.hasPrefix("on 4 Mar"))
        #expect(text.hasSuffix(", 2099 ok"))
        #expect(editor.all.count == 1)
    }

    @Test func removing_drops_the_node() async {
        let editor = await open(.remove)
        #expect(editor.all == [.replaceText(blockId: "b", text: "on  ok", base: "on \u{FFFC} ok")])
    }

    @Test func toggling_the_time_falls_back_to_at_for_an_offset_the_new_list_lacks() {
        #expect(DateMentionRemind.afterToggle("15m", hasTime: false) == "at")
        #expect(DateMentionRemind.afterToggle("1d", hasTime: false) == "1d")
        #expect(DateMentionRemind.afterToggle("none", hasTime: true) == "none")
    }
}

private func note(_ title: String) -> NoteSummary {
    NoteSummary(id: title, title: title, folderPath: nil, emoji: nil, createdAt: nil, modifiedAt: nil, aliases: [])
}
