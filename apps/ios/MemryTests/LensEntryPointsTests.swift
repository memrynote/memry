import Foundation
import MemryCore
import SwiftUI
import Testing

@testable import Memry

// Lens step 08 (#5981): where each app-wide Lens entry point saves by default,
// that scanned text reaches the Quick Capture draft without replacing what was
// typed, that ⇧⌘D and ⇧⌘T take keys no other command holds and show in the ⌘P
// palette, and that Lens telemetry carries only enumerable values.

@MainActor
@Suite("Lens entry points", .serialized)
struct LensEntryPointsTests {
    private let today = "2099-06-15"

    // MARK: Destinations

    @Test func every_capture_kind_maps_to_a_lens_destination() {
        #expect(CaptureKind.inbox.lensDestination(today: today) == .inbox)
        #expect(CaptureKind.task.lensDestination(today: today) == .inbox, "a task holds no attachments")
        #expect(CaptureKind.note.lensDestination(today: today) == .newNote(title: "", folderPath: nil))
        #expect(CaptureKind.journal.lensDestination(today: today) == .journal(date: today))
        for kind in CaptureKind.allCases {
            if case let .journal(date) = kind.lensDestination(today: today) {
                #expect(JournalDates.date(date) != nil, "a journal day is addressed by its YYYY-MM-DD date")
            }
        }
    }

    @Test func quick_capture_scans_follow_the_picked_chip_and_return_to_capture() {
        let document = LensEntry.quickCapture(kind: .journal, today: today)
        #expect(document.kind == .document(LensLaunchRequest(
            initialSource: .documentScan, defaultDestination: .journal(date: today)
        )))
        #expect(document.returnsToCapture)
    }

    @Test func the_scan_document_command_falls_back_to_a_new_note_without_inbox() {
        #expect(LensEntry.scanDocumentCommand(inboxOn: true).kind == .document(LensLaunchRequest(
            initialSource: .documentScan, defaultDestination: .inbox
        )))
        #expect(LensEntry.scanDocumentCommand(inboxOn: false).kind == .document(LensLaunchRequest(
            initialSource: .documentScan, defaultDestination: .newNote(title: "", folderPath: nil)
        )))
    }

    // MARK: Commands

    @Test func scan_commands_have_their_own_keys() {
        let all = AppCommand.fixed + AppCommand.pageNumbers.map(AppCommand.page)
        #expect(Set(all.map(\.shortcut)).count == all.count)
        #expect(AppCommand.scanDocument.shortcut.symbols == "⇧⌘D")
        #expect(AppCommand.scanText.shortcut.symbols == "⇧⌘T")
        #expect(AppCommand.scanDocument.id == "capture.scanDocument")
        #expect(AppCommand.scanText.id == "capture.scanText")
        #expect(AppCommand.newItem.contains(.scanDocument) && AppCommand.newItem.contains(.scanText))
    }

    @Test func the_palette_lists_and_runs_the_scans_only_when_they_can_run() {
        var opened: [String] = []
        let tasks = TasksRouter()
        let journal = JournalRouter()
        let rails = SideRails(defaults: UserDefaults(suiteName: "LensEntryPointsTests.\(UUID())") ?? .standard)
        journal.tabs = tasks
        func commands(scans: Bool) -> VaultCommands {
            VaultCommands(
                tasks: tasks, journal: journal, pages: [], newNote: nil, quickCapture: nil,
                scanDocument: scans ? { opened.append("document") } : nil,
                scanText: scans ? { opened.append("text") } : nil,
                search: {}, sideRails: rails, commandPalette: { _ in }
            )
        }

        let offered = commands(scans: true)
        #expect(offered.paletteCommands(matching: "scan") == [.scanDocument, .scanText])
        offered.run(.scanDocument)
        offered.run(.scanText)
        #expect(opened == ["document", "text"])

        let unavailable = commands(scans: false)
        #expect(unavailable.paletteCommands(matching: "scan").isEmpty)
        unavailable.run(.scanDocument)
        #expect(opened.count == 2)
    }

    // MARK: Telemetry

    private static let allowedSources: Set = ["document_scan", "camera", "photo_library", "choose_source"]
    private static let allowedModes: Set = ["searchable_pdf", "images", "ocr_text", "document_and_text"]
    private static let allowedDestinations: Set = ["current_note", "existing_note", "new_note", "journal", "inbox"]
    private static let allowedBuckets: Set = ["0", "1", "2_5", "6_plus"]

    @Test func scan_events_carry_only_enumerable_values() throws {
        let secret = "Divorce settlement 1-2-3"
        let destinations: [LensDestination] = [
            .currentNote(id: secret, title: secret), .existingNote(id: secret, title: secret),
            .newNote(title: secret, folderPath: secret), .journal(date: "2099-06-15"), .inbox
        ]
        for source in LensCaptureSource.allCases {
            for mode in LensOutputMode.allCases {
                for destination in destinations {
                    let facts = LensScanFacts(
                        source: source, mode: mode, destination: destination.kind,
                        pageCount: 3, outcome: .success, duration: 1.5
                    )
                    let event = LensTelemetry.scanCompleted(facts, surface: .home)
                    #expect(event.name == .lensScanCompleted)
                    #expect(Self.allowedSources.contains(event.source ?? ""))
                    #expect(Self.allowedDestinations.contains(event.objectType ?? ""))
                    #expect(event.dimensions == ["format": LensTelemetry.value(mode)])
                    #expect(Self.allowedModes.contains(LensTelemetry.value(mode)))
                    #expect(event.metrics?.itemCount == 3)
                    let json = String(bytes: try JSONEncoder().encode(event), encoding: .utf8) ?? ""
                    #expect(!json.contains(secret), "no title, id or folder leaves the device")
                }
            }
        }
    }

    @Test func ocr_events_bucket_page_counts_into_one_allowed_dimension() throws {
        let allowedKeys = Set([TelemetryDimensionKey.resultBucket.rawValue])
        for count in [0, 1, 2, 5, 6, 100] {
            let event = LensTelemetry.ocrCompleted(
                source: "lens_pages", pageCount: count, outcome: .success, surface: .notes
            )
            #expect(event.name == .lensOcrCompleted)
            let dimensions = try #require(event.dimensions)
            #expect(dimensions.count == 1, "the contract allows one dimension per event")
            #expect(Set(dimensions.keys).isSubset(of: allowedKeys))
            #expect(Self.allowedBuckets.contains(dimensions.values.first ?? ""))
        }
        #expect(LensTelemetry.pageCountBucket(1) == "1")
        #expect(LensTelemetry.pageCountBucket(5) == "2_5")
        #expect(LensTelemetry.pageCountBucket(6) == "6_plus")
    }

    @Test func ocr_outcome_reflects_whether_recognition_ran() {
        #expect(LensTelemetry.outcome(.idle) == .skipped)
        #expect(LensTelemetry.outcome(.running(completed: 1, total: 2)) == .canceled)
        #expect(LensTelemetry.outcome(.failed(ErrorMapping.lensOCRFailed)) == .failed)
    }
}
