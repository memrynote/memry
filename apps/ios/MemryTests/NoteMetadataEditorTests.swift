//
//  NoteMetadataEditorTests.swift
//  N701 - N705, held to the shapes the payload really carries.
//

import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

/// Records every metadata write it is asked to make.
private final class ScriptedMetadataWriter: NoteMetadataWriting, @unchecked Sendable {
    enum Call: Equatable {
        case rename(String)
        case icon(String?)
        case tags([String])
        case aliases([String])
        case cover(String?, Double)
        case property(String, String)
        case clear(String)
        case renameProperty(String, String)
        case reorder([String])
        case definition(String, String)
    }

    let calls = Mutex<[Call]>([])
    private let failure: Error?

    init(failure: Error? = nil) {
        self.failure = failure
    }

    private func record(_ call: Call) throws {
        calls.withLock { $0.append(call) }
        if let failure { throw failure }
    }

    func rename(id: String, title: String) async throws { try record(.rename(title)) }
    func setIcon(id: String, icon: String?, iconColor: String?) async throws { try record(.icon(icon)) }
    func setTags(id: String, tags: [String]) async throws { try record(.tags(tags)) }
    func setAliases(id: String, aliases: [String]) async throws { try record(.aliases(aliases)) }
    func setCover(id: String, url: String?, offsetY: Double) async throws {
        try record(.cover(url, offsetY))
    }
    func setProperty(id: String, name: String, valueJson: String) async throws {
        try record(.property(name, valueJson))
    }
    func clearProperty(id: String, name: String) async throws { try record(.clear(name)) }
    func renameProperty(id: String, from: String, to: String) async throws {
        try record(.renameProperty(from, to))
    }
    func reorderProperties(id: String, names: [String]) async throws {
        try record(.reorder(names))
    }
    func ensurePropertyDefinition(name: String, typeName: String) async throws {
        try record(.definition(name, typeName))
    }

    var all: [Call] { calls.withLock { $0 } }
}

private func property(
    _ name: String,
    _ valueJson: String,
    type: String? = nil,
    options: String? = nil
) -> NoteProperty {
    NoteProperty(
        name: name,
        valueJson: valueJson,
        typeName: type,
        optionsJson: options,
        color: nil
    )
}

@Suite("N704 property values become the JSON the payload carries")
struct NotePropertyJSONTests {

    /// **A number must land as a JSON number.**
    ///
    /// Written as text it would retype the property, and FR-048 would then
    /// refuse every later edit of it. This is the encoding bug that is
    /// invisible until the second edit.
    @Test func a_number_encodes_as_a_number_not_a_string() {
        #expect(NotePropertyJSON.encode("42", as: .number) == "42")
        #expect(NotePropertyJSON.encode(" 42 ", as: .number) == "42")
        #expect(NotePropertyJSON.encode("3.5", as: .number) == "3.5")
        // And something that is not a number is refused rather than guessed,
        // so the caller can decline to write.
        #expect(NotePropertyJSON.encode("forty two", as: .number) == nil)
    }

    @Test func a_checkbox_encodes_as_a_boolean() {
        #expect(NotePropertyJSON.encode("true", as: .checkbox) == "true")
        #expect(NotePropertyJSON.encode("false", as: .checkbox) == "false")
        // Anything that is not "true" is false, rather than a third state.
        #expect(NotePropertyJSON.encode("", as: .checkbox) == "false")
    }

    /// The two array types stay arrays even with one entry: the type is the
    /// array, and a bare string would retype the property.
    @Test func the_list_types_encode_as_arrays() {
        #expect(NotePropertyJSON.encode("one, two", as: .multiselect) == "[\"one\",\"two\"]")
        #expect(NotePropertyJSON.encode("only", as: .relation) == "[\"only\"]")
        #expect(NotePropertyJSON.encode("", as: .multiselect) == "[]")
    }

    @Test func the_string_types_encode_as_strings() {
        for kind: NotePropertyKind in [.text, .date, .url, .status, .select, .project] {
            #expect(
                NotePropertyJSON.encode("a value", as: kind) == "\"a value\"",
                "\(kind) must encode as a string"
            )
        }
    }

    /// **A type this build has never heard of still edits**, as text. A
    /// property written before its definition arrived is legal (§13.7.1) and
    /// is exactly the case that would otherwise be unreachable.
    @Test func an_unknown_type_encodes_as_text_rather_than_being_refused() {
        #expect(NotePropertyJSON.encode("something", as: nil) == "\"something\"")
    }

    /// Decoding is what an editor starts from, and it must survive every
    /// shape the payload can hold.
    @Test func decoding_gives_the_editor_something_to_start_from() {
        #expect(NotePropertyJSON.decode(property("a", "\"text\"")) == "text")
        #expect(NotePropertyJSON.decode(property("a", "42")) == "42")
        #expect(NotePropertyJSON.decode(property("a", "true")) == "true")
        #expect(NotePropertyJSON.decode(property("a", "[\"x\",\"y\"]")) == "x, y")
        // A cleared property is empty rather than the word "null", which is
        // the wire's word and not the user's.
        #expect(NotePropertyJSON.decode(property("a", "null")) == "")
    }

    /// A round trip must not change the JSON type, or the second edit is a
    /// retype the core refuses.
    @Test func a_round_trip_preserves_the_json_type() {
        let cases: [(String, NotePropertyKind)] = [
            ("42", .number),
            ("true", .checkbox),
            ("[\"x\",\"y\"]", .multiselect),
            ("\"text\"", .text),
        ]
        for (json, kind) in cases {
            let text = NotePropertyJSON.decode(property("a", json, type: kind.rawValue))
            #expect(
                NotePropertyJSON.encode(text, as: kind) == json,
                "\(kind) did not round-trip: \(json) -> \(text)"
            )
        }
    }
}

@Suite("N208 a cover is read from an unknown payload key")
struct NoteCoverTests {

    /// The one shape seen in the wild is understood; nothing else claims the
    /// key is defined.
    @Test func a_recognised_cover_shape_is_read() {
        let cover = NoteCover.of("{\"url\":\"memry://cover/1\",\"offsetY\":0.25}")
        #expect(cover?.url == "memry://cover/1")
        #expect(cover?.offsetY == 0.25)
    }

    /// **An unrecognised shape draws nothing rather than a broken frame.**
    /// `coverImage` is an unknown key, so this client must not assume it
    /// knows what is inside.
    @Test func an_unrecognised_shape_is_ignored_rather_than_guessed_at() {
        #expect(NoteCover.of(nil) == nil)
        #expect(NoteCover.of("null") == nil)
        #expect(NoteCover.of("\"just a string\"") == nil)
        #expect(NoteCover.of("{\"notUrl\":1}") == nil)
        #expect(NoteCover.of("{\"url\":\"\"}") == nil)
        #expect(NoteCover.of("not json at all") == nil)
    }

    /// A missing offset centres rather than failing, and a wild one is
    /// clamped: the offset decides what is visible, so an out-of-range value
    /// would show an empty frame.
    @Test func the_offset_defaults_and_clamps() {
        #expect(NoteCover.of("{\"url\":\"u\"}")?.offsetY == 0.5)
        #expect(NoteCover.of("{\"url\":\"u\",\"offsetY\":9}")?.offsetY == 1)
        #expect(NoteCover.of("{\"url\":\"u\",\"offsetY\":-4}")?.offsetY == 0)
    }
}

@Suite("N702 / N705 the metadata writes")
@MainActor
struct NoteMetadataViewModelTests {

    @Test func renaming_reaches_the_core() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.rename(to: "A new title", current: "Old")

        #expect(writer.all == [.rename("A new title")])
        #expect(model.status == .idle)
    }

    /// #4787: a title saved as the app leaves. iOS may suspend the app once
    /// no background task is held, so the write lands before the last ends.
    @Test func a_saved_title_lands_before_the_app_may_be_suspended() async throws {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)
        var held = 0
        var landedAtRelease: [[ScriptedMetadataWriter.Call]] = []
        model.hold = {
            held += 1
            return {
                held -= 1
                landedAtRelease.append(writer.all)
            }
        }

        model.save(title: "New", current: "Old")
        #expect(held == 1, "nothing keeps the app running while the title is written")
        for _ in 0..<300 where held > 0 {
            try await Task.sleep(for: .milliseconds(10))
        }

        #expect(landedAtRelease == [[.rename("New")]])
    }

    /// A metadata write sits in the outbox until a pass pushes it. A title
    /// edit that asked for none waited for the next foreground (#2910).
    @Test func every_landed_write_asks_for_a_sync_pass() async {
        let model = NoteMetadataViewModel(noteId: "note-1", writer: ScriptedMetadataWriter())
        var requests = 0
        model.requestSync = { requests += 1 }

        await model.rename(to: "New", current: "Old")
        await model.setIcon("🌱")
        await model.setTags(["a"])
        await model.setCover(url: "u", offsetY: 0.5)
        await model.setProperty("Status", input: "x", kind: .text)
        await model.clearProperty("Status")
        _ = await model.addProperty(named: "Due", kind: .date, existing: [])
        #expect(requests == 7)

        await model.rename(to: "Same", current: "Same")
        #expect(requests == 7, "nothing written, nothing to push")

        let failing = NoteMetadataViewModel(
            noteId: "note-1",
            writer: ScriptedMetadataWriter(failure: StorageError.Failed(what: "x"))
        )
        failing.requestSync = { requests += 1 }
        await failing.rename(to: "New", current: "Old")
        #expect(requests == 7, "a write that did not land has nothing to push")
    }

    /// An unchanged title writes nothing: every write is a payload merge and
    /// an outbox row, so tapping in and out must not enqueue a push.
    @Test func renaming_to_the_same_title_writes_nothing() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.rename(to: "Same", current: "Same")

        #expect(writer.all.isEmpty)
    }

    /// #4680: every page on the note re-reads after a title lands, and only
    /// then: an unchanged title or a failed write announces nothing.
    @Test func only_a_landed_rename_announces_the_saved_title() async {
        let id = "note-\(UUID().uuidString)"
        var announced = 0
        let observer = NotificationCenter.default.addObserver(
            forName: NoteReadViewModel.titleSaved, object: id, queue: nil
        ) { _ in announced += 1 }
        defer { NotificationCenter.default.removeObserver(observer) }
        let model = NoteMetadataViewModel(noteId: id, writer: ScriptedMetadataWriter())
        let failing = NoteMetadataViewModel(
            noteId: id, writer: ScriptedMetadataWriter(failure: StorageError.Failed(what: "x"))
        )

        await model.rename(to: "Same", current: "Same")
        await failing.rename(to: "New", current: "Old")
        #expect(announced == 0)
        await model.rename(to: "New", current: "Old")
        #expect(announced == 1)
    }

    /// Clearing an icon is `nil`, which the core writes as an explicit null
    /// rather than removing the key (§13.4).
    @Test func the_icon_sets_and_clears() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.setIcon("🌱")
        await model.setIcon(nil)

        #expect(writer.all == [.icon("🌱"), .icon(nil)])
    }

    /// **Tags are written as the whole array**, because that is the shape of
    /// the payload field and of §13.2's field-level merge.
    @Test func adding_a_tag_writes_the_whole_array() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        let next = await model.addTag("research", to: ["existing"])

        #expect(next == ["existing", "research"])
        #expect(writer.all == [.tags(["existing", "research"])])
    }

    /// A duplicate is a no-op rather than a second entry, and it writes
    /// nothing at all.
    @Test func adding_a_tag_the_note_already_has_writes_nothing() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        let next = await model.addTag("existing", to: ["existing"])

        #expect(next == ["existing"])
        #expect(writer.all.isEmpty)
    }

    @Test func removing_a_tag_writes_the_remainder() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        let next = await model.removeTag("gone", from: ["kept", "gone"])

        #expect(next == ["kept"])
        #expect(writer.all == [.tags(["kept"])])
    }

    /// Removing a tag the note does not carry writes nothing.
    @Test func removing_an_absent_tag_writes_nothing() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        _ = await model.removeTag("never", from: ["kept"])

        #expect(writer.all.isEmpty)
    }

    /// **An unrepresentable value writes nothing**, rather than guessing a
    /// shape that would retype the property and make FR-048 refuse every
    /// later edit.
    @Test func a_value_that_cannot_be_represented_writes_nothing() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        let wrote = await model.setProperty("count", input: "not a number", kind: .number)

        #expect(!wrote)
        #expect(writer.all.isEmpty, "nothing may be written for a value we cannot encode")
        guard case let .failed(error) = model.status else {
            Issue.record("expected a failure, got \(model.status)")
            return
        }
        #expect(!error.title.isEmpty)
    }

    @Test func a_property_write_carries_the_encoded_json() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.setProperty("count", input: "7", kind: .number)

        #expect(writer.all == [.property("count", "7")])
    }

    @Test func clearing_a_property_reaches_the_core() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.clearProperty("count")

        #expect(writer.all == [.clear("count")])
    }

    /// A failed write is mapped through `ErrorMapping`, never raw.
    @Test func a_failed_write_is_mapped() async {
        let writer = ScriptedMetadataWriter(
            failure: StorageError.Failed(what: "the disk is full")
        )
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.rename(to: "New", current: "Old")

        guard case let .failed(error) = model.status else {
            Issue.record("expected a failure, got \(model.status)")
            return
        }
        #expect(error.code != ErrorMapping.unrecognised.code)
        // Constitution II: the payload must not be echoed at the user.
        #expect(!(error.guidance ?? "").contains("the disk is full"))
    }

    /// **Absent, not disabled.** With no writer there is nothing to write
    /// through, so no field may offer to save.
    @Test func a_note_with_no_writer_cannot_be_edited() async {
        let model = NoteMetadataViewModel(noteId: "note-1", writer: nil)
        #expect(!model.canEdit)

        await model.rename(to: "New", current: "Old")
        await model.setIcon("🌱")
        #expect(model.status == .idle)
    }

    // MARK: - The cover (N703)

    /// A cover stores the **url** the reader resolves, not an attachment id:
    /// Q4 binds a block url to an attachment by its filename's basename, so an
    /// id here would be something the reader cannot resolve.
    @Test func setting_a_cover_writes_its_url_and_offset() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.setCover(url: "cover.png", offsetY: 0.25)

        #expect(writer.all == [.cover("cover.png", 0.25)])
    }

    /// Removing a cover is `nil`, which the core writes as an explicit null
    /// rather than removing the key (§13.4).
    @Test func removing_a_cover_sends_nil() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.setCover(url: nil, offsetY: 0.5)

        #expect(writer.all == [.cover(nil, 0.5)])
    }

    /// Repositioning keeps the same picture and moves only what is visible.
    @Test func repositioning_keeps_the_picture() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.setCover(url: "cover.png", offsetY: 0.0)
        await model.setCover(url: "cover.png", offsetY: 1.0)

        #expect(writer.all == [.cover("cover.png", 0.0), .cover("cover.png", 1.0)])
    }

    /// A read-only note offers no cover at all.
    @Test func a_note_with_no_writer_cannot_set_a_cover() async {
        let model = NoteMetadataViewModel(noteId: "note-1", writer: nil)
        await model.setCover(url: "cover.png", offsetY: 0.5)
        #expect(model.status == .idle)
    }
}

@Suite("Note properties: rename, add, relations (desktop parity)")
@MainActor
struct NotePropertyEditingTests {

    /// Desktop `properties:rename`: this note only, value kept.
    @Test func renaming_a_property_reaches_the_core() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        let now = await model.renameProperty("area", to: " Area ", existing: ["area", "effort"])

        #expect(now == "Area")
        #expect(writer.all == [.renameProperty("area", "Area")])
    }

    @Test func renaming_onto_a_name_the_note_has_is_refused_without_a_write() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        let now = await model.renameProperty("area", to: "effort", existing: ["area", "effort"])

        #expect(now == "area")
        #expect(writer.all.isEmpty)
        guard case .failed = model.status else {
            Issue.record("expected a failure, got \(model.status)")
            return
        }
    }

    @Test func an_empty_or_unchanged_name_writes_nothing() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.renameProperty("area", to: "  ", existing: ["area"])
        await model.renameProperty("area", to: "area", existing: ["area"])

        #expect(writer.all.isEmpty)
        #expect(model.status == .idle)
    }

    /// Desktop `reorderProperties`: a moved order is written, an unchanged one is not.
    @Test func a_new_order_is_written_and_an_unchanged_one_is_not() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.reorderProperties(["area", "effort"], current: ["area", "effort"])
        await model.reorderProperties(["effort", "area"], current: ["area", "effort"])

        #expect(writer.all == [.reorder(["effort", "area"])])
        #expect(model.status == .idle)
    }

    /// `getDefaultValueForType`, and a definition first for the choice types.
    @Test func adding_a_property_writes_desktops_default_for_its_type() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        #expect(await model.addProperty(named: "Done?", kind: .checkbox, existing: []) == "Done?")
        #expect(await model.addProperty(named: "", kind: .number, existing: []) == "Number")
        #expect(await model.addProperty(named: "", kind: .relation, existing: []) == "Relation")
        #expect(await model.addProperty(named: "Stage", kind: .status, existing: []) == "Stage")
        #expect(await model.addProperty(named: "", kind: .url, existing: []) == "URL")

        #expect(writer.all == [
            .property("Done?", "false"),
            .property("Number", "0"),
            .property("Relation", "[]"),
            .definition("Stage", "status"),
            .property("Stage", "null"),
            .property("URL", "\"\""),
        ])
    }

    @Test func a_new_name_is_made_unique_and_project_is_offered_once() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        let text = await model.addProperty(named: "", kind: .text, existing: ["Text", "Text 2"])
        let project = await model.addProperty(named: "anything", kind: .project, existing: ["project"])

        #expect(text == "Text 3")
        #expect(project == nil)
        #expect(writer.all == [.property("Text 3", "\"\"")])
    }

    @Test func a_new_date_starts_as_an_iso_instant() {
        let json = NotePropertyKind.date.defaultValueJSON(now: Date(timeIntervalSince1970: 0))
        #expect(json == "\"1970-01-01T00:00:00.000Z\"")
    }

    @Test func relations_are_written_as_a_deduplicated_uri_list() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)
        let a = NoteRelationValue.uri(noteId: "a1")

        await model.setRelations("Related", [a, a, "memry://note/b2"])
        await model.setRelations("Related", [])

        #expect(writer.all == [
            .property("Related", #"["memry://note/a1","memry://note/b2"]"#),
            .property("Related", "[]"),
        ])
    }

    /// Desktop `ProjectEditor`: the reserved `project` property holds project
    /// names as a JSON array, toggled case-insensitively (#4153).
    @Test func picking_a_project_writes_its_name_into_the_project_list() async {
        let writer = ScriptedMetadataWriter()
        let model = NoteMetadataViewModel(noteId: "note-1", writer: writer)

        await model.toggleProject("Name", in: NoteProjectValue.names("[]"))
        await model.toggleProject("name", in: ["Name", "Other"])
        await model.removeProject("Other", from: ["Other"])

        #expect(writer.all == [
            .property("project", #"["Name"]"#),
            .property("project", #"["Other"]"#),
            .property("project", "[]"),
        ])
    }

    @Test func a_project_value_reads_as_names_whatever_was_stored() {
        #expect(NoteProjectValue.names(#"["Alpha","Beta"]"#) == ["Alpha", "Beta"])
        #expect(NoteProjectValue.names("null").isEmpty)
        #expect(NoteProjectValue.names("[]").isEmpty)
    }
}

@Suite("Note property types and values, as desktop resolves them")
struct NotePropertyKindTests {

    /// `resolvePropertyType`: project name, relation value, definition,
    /// then `inferPropertyType`.
    @Test func the_type_ladder_matches_desktop() {
        #expect(NotePropertyKind.of(property("project", "[]")) == .project)
        #expect(NotePropertyKind.of(property("x", #"["memry://note/a"]"#, type: "text")) == .relation)
        #expect(NotePropertyKind.of(property("x", "\"a\"", type: "select")) == .select)
        #expect(NotePropertyKind.of(property("x", "true")) == .checkbox)
        #expect(NotePropertyKind.of(property("x", "0")) == .number)
        #expect(NotePropertyKind.of(property("x", "\"2026-10-21T00:00:00.000Z\"")) == .date)
        #expect(NotePropertyKind.of(property("x", "\"2026-10-21\"")) == .date)
        #expect(NotePropertyKind.of(property("x", "\"https://memry.app\"")) == .url)
        #expect(NotePropertyKind.of(property("x", "\"hello\"")) == nil)
        #expect(NotePropertyKind.of(property("x", "[]")) == nil)
        #expect(NotePropertyKind.of(property("x", "null")) == nil)
    }

    @Test func a_date_reads_both_stored_shapes_and_writes_desktops() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 3 * 3600) ?? .gmt
        let day = NotePropertyDate.parse("2026-10-21", calendar: calendar)
        #expect(day.map { calendar.component(.day, from: $0) } == 21)
        #expect(day.map { NotePropertyDate.encode(day: $0, calendar: calendar) } == "2026-10-20T21:00:00.000Z")
        #expect(NotePropertyDate.parse("2026-10-20T21:00:00.000Z") != nil)
        #expect(NotePropertyDate.parse("2026-10-20T21:00:00Z") != nil)
        #expect(NotePropertyDate.parse("21 Oct") == nil)
        #expect(NotePropertyDate.parse("2026-02-30") == nil)
    }
}

@Suite("Tag field search, after desktop's TagInputPopup")
struct NoteTagSuggestionsTests {
    let all = ["Research", "reading", "Work", "café"]

    @Test func typing_filters_by_substring_and_skips_carried_tags() {
        #expect(NoteTagSuggestions.matching("rE", all: all, current: ["reading"]) == ["Research"])
        #expect(NoteTagSuggestions.matching("", all: all, current: ["work"]) == ["Research", "reading", "café"])
    }

    @Test func create_is_offered_only_for_a_new_spelling() {
        #expect(NoteTagSuggestions.createCandidate(" ideas ", all: all, current: []) == "ideas")
        #expect(NoteTagSuggestions.createCandidate("research", all: all, current: []) == nil)
        #expect(NoteTagSuggestions.createCandidate("mine", all: all, current: ["Mine"]) == nil)
        #expect(NoteTagSuggestions.createCandidate("  ", all: all, current: []) == nil)
    }

    @Test func return_adds_the_existing_spelling_or_the_typed_text() {
        #expect(NoteTagSuggestions.commitTarget("work", all: all) == "Work")
        #expect(NoteTagSuggestions.commitTarget("new one", all: all) == "new one")
        #expect(NoteTagSuggestions.commitTarget(" ", all: all) == nil)
    }
    @Test func the_names_line_adds_renames_in_place_and_removes() {
        #expect(NoteNames.replacing(nil, with: " AI ", in: ["ML"]) == ["ML", "AI"])
        #expect(NoteNames.replacing(nil, with: "  ", in: ["ML"]) == ["ML"])
        #expect(NoteNames.replacing("ML", with: "Learning", in: ["ML", "AI"]) == ["Learning", "AI"])
        #expect(NoteNames.replacing("ML", with: "", in: ["ML", "AI"]) == ["AI"])
    }
}

/// The property row drives these as it does: focus in begins, Return or
/// leaving the field takes, and Clear empties the draft and rebases.
@Suite("Typed property values reach the payload once, never over a Clear (#4616)")
@MainActor
struct NotePropertyDraftCommitsTests {
    private func row() -> (NoteMetadataViewModel, ScriptedMetadataWriter, DraftCommits) {
        let writer = ScriptedMetadataWriter()
        return (NoteMetadataViewModel(noteId: "note-1", writer: writer), writer, DraftCommits())
    }

    /// What the row does when an edit ends: Return is `explicit`, a blur or
    /// the row going is not.
    private func end(
        _ commits: inout DraftCommits, _ draft: String, _ model: NoteMetadataViewModel,
        explicit: Bool = false
    ) async {
        if let value = commits.take(draft, explicit: explicit) {
            await model.setProperty("Status", input: value, kind: .text)
        }
    }

    @Test func a_clear_then_leaving_the_field_leaves_it_null() async {
        var (model, writer, commits) = row()
        commits.begin("old")
        await model.clearProperty("Status")
        commits.rebase("")
        await end(&commits, "", model)
        #expect(writer.all == [.clear("Status")])
    }

    @Test func a_clear_then_return_without_typing_leaves_it_null() async {
        var (model, writer, commits) = row()
        await model.clearProperty("Status")
        commits.rebase("")
        commits.begin("")
        await end(&commits, "", model, explicit: true)
        #expect(writer.all == [.clear("Status")])
    }

    @Test func a_clear_then_typing_and_return_writes_the_new_value() async {
        var (model, writer, commits) = row()
        commits.begin("old")
        await model.clearProperty("Status")
        commits.rebase("")
        await end(&commits, "new", model, explicit: true)
        #expect(writer.all == [.clear("Status"), .property("Status", "\"new\"")])
    }

    @Test func return_then_leaving_the_field_writes_once() async {
        var (model, writer, commits) = row()
        commits.begin("")
        await end(&commits, "typed", model, explicit: true)
        await end(&commits, "typed", model)
        #expect(writer.all == [.property("Status", "\"typed\"")])
    }

    @Test func an_untouched_field_or_an_emptied_one_left_writes_nothing() async {
        var (model, writer, commits) = row()
        commits.begin("old")
        await end(&commits, "old", model, explicit: true)
        commits.begin("old")
        await end(&commits, "", model)
        await end(&commits, "late", model)
        #expect(writer.all.isEmpty)
    }

    @Test func return_on_an_emptied_field_writes_the_empty_value_once() async {
        var (model, writer, commits) = row()
        commits.begin("old")
        await end(&commits, "", model, explicit: true)
        await end(&commits, "", model)
        #expect(writer.all == [.property("Status", "\"\"")])
    }

    @Test func return_on_an_emptied_number_refuses_and_writes_nothing() async {
        var (model, writer, commits) = row()
        commits.begin("3")
        if let value = commits.take("", explicit: true) {
            await model.setProperty("Count", input: value, kind: .number)
        }
        #expect(writer.all.isEmpty)
        guard case let .failed(error) = model.status else {
            Issue.record("expected a failure, got \(model.status)")
            return
        }
        #expect(error.code == "property.unrepresentable")
    }
}
