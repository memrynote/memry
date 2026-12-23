//
//  JournalScanTextTests.swift
//  #6120, REVIEW-6134, VERIFY-6134: Scan text into a journal day, on a real
//  day page in a window. The camera runs only in a block
//  (`BlockTextView`), an empty day's too, and the preview is written only
//  through Insert. A scan that ends any other way takes back the empty line
//  made for it, while the core still holds it empty, and never deletes the
//  day: an empty day keeps the entry its line made (FOLD-6134).
//

import Foundation
import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

/// Today's page in a window.
private struct ScanDay {
    let vault: JournalTestVault
    let page: JournalDayPageModel
    let window: UIWindow
    @MainActor var session: EditorSession { page.editor.session }
}

/// A device whose camera reads text, with camera access on.
@MainActor
private struct CameraScansText: CameraTextCaptureChecking {
    func canCaptureTextFromCamera(on _: UIResponder & UIKeyInput) -> Bool { true }
    func cameraAuthorizationStatus() -> CaptureAuthorizationStatus { .authorized }
}

/// How a scan with a preview ends without Insert.
enum JournalScanEnding: String, CaseIterable {
    /// UIKit's Cancel, its preview emptied first.
    case cancel
    /// The caret leaves the block (B1): UIKit's own resign keeps
    /// marked text, so the block ends the scan first.
    case resign
    /// The app resigns, then goes to the background (B4); UIKit
    /// cancels the camera after.
    case background
}

extension KeyWindowSuites {
    @MainActor
    @Suite("Journal Scan text", .serialized)
    struct JournalScanTextTests {
        /// Today's page in a window, its body holding `text` when given.
        /// `pulled` false: a peer wrote `text`, and the entry synced here
        /// without its body, as after a first sync (VERIFY-6134 probe N).
        private func open(_ text: String? = nil, pulled: Bool = true) async throws -> ScanDay {
            let vault = try JournalTestVault()
            let context = JournalVaultContext(
                reader: CoreNotesReader(vault: vault.vault, executor: CoreExecutor()),
                filler: nil, writer: nil, editor: nil, metadataWriter: nil, search: nil, noteTasks: nil
            )
            vault.store.context = context
            if let text, !pulled {
                try vault.write(text, on: JournalTestVault.today)
                let id = try #require(try vault.journal.entryId(date: JournalTestVault.today))
                let docs = "('\(id)', 'local.\(id)')"
                try execute(
                    """
                    DELETE FROM yjs_updates WHERE doc_id IN \(docs);
                    DELETE FROM yjs_snapshots WHERE doc_id IN \(docs);
                    DELETE FROM note_bodies WHERE note_id = '\(id)';
                    """,
                    in: vault.directory.appendingPathComponent(VaultFiles.dataDatabaseName).path
                )
            }
            await vault.store.loadDay(JournalTestVault.today)
            let page = JournalDayPageModel(store: vault.store, date: JournalTestVault.today, context: context)
            await page.load()
            if let text, pulled { #expect(await page.writeFirstLine(text)) }
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: JournalDayPage(
                store: vault.store, date: JournalTestVault.today, model: page, isShown: true, open: { _ in },
                titleCollapsed: .constant(false), fog: JournalFog.Shown()
            ))
            window.makeKeyAndVisible()
            // The page drawn and its first reads done, as when its menu is tapped.
            await until { !views(UITextView.self, in: window).isEmpty || page.read.preview == .notPulled }
            return ScanDay(vault: vault, page: page, window: window)
        }

        private func views<T: UIView>(_ type: T.Type, in window: UIWindow) -> [T] {
            func all(_ view: UIView) -> [T] { ((view as? T).map { [$0] } ?? []) + view.subviews.flatMap(all) }
            return window.rootViewController?.view.map(all) ?? []
        }

        /// Ends the moment `condition` holds. The 30 s bound only stops one that never does: 6 s
        /// ended the wait for the day's first block to take the caret on a loaded runner, and
        /// `scan` then found no block (#3967).
        private func until(_ condition: () -> Bool) async {
            for _ in 0 ..< 1_500 where !condition() {
                try? await Task.sleep(for: .milliseconds(20))
            }
        }

        /// Scan text from the day's menu: the block that takes the caret,
        /// with the camera asked of it as UIKit's `captureTextFromCamera`
        /// asks (the Simulator has no camera).
        private func scan(_ day: ScanDay) async throws -> BlockTextView {
            day.session.cameraTextChecker = CameraScansText()
            await day.page.scanText()
            await until { views(BlockTextView.self, in: day.window).contains { $0.isFirstResponder } }
            let block = try #require(
                views(BlockTextView.self, in: day.window).first { $0.isFirstResponder },
                "no block took the caret for the scan"
            )
            #expect(
                !views(UITextView.self, in: day.window).contains { !($0 is BlockTextView) },
                "the empty day's first line field is drawn"
            )
            block.cameraAccess = { .notDetermined }
            block.beginCameraScan()
            return block
        }

        private func preview(_ view: BlockTextView, _ text: String) {
            view.setMarkedText(text, selectedRange: NSRange(location: (text as NSString).length, length: 0))
        }

        /// Cancel: UIKit empties the preview, then ends the scan.
        private func cancel(_ view: BlockTextView) {
            view.setMarkedText("", selectedRange: NSRange())
            view.unmarkText()
        }

        private func blocks(_ day: ScanDay) async -> [Block] {
            (try? await day.page.bridge.blocks(id: day.page.read.route.id)) ?? []
        }

        private func stored(_ day: ScanDay) async -> [String] {
            await blocks(day).map { $0.inline.map(\.text).joined() }
        }

        private func expectStored(_ day: ScanDay, _ body: [String]) async {
            for _ in 0 ..< 1_500 where await stored(day) != body {
                try? await Task.sleep(for: .milliseconds(20))
            }
            #expect(await stored(day) == body)
        }

        /// Every write the page's editor queued has landed.
        private func settle(_ day: ScanDay) async {
            var last: Task<Void, Never>?
            while let tail = day.session.tail, tail != last {
                last = tail
                await tail.value
            }
        }

        /// The scan's writes landed, and the day still has its entry: the
        /// scan never deletes a day (FOLD-6134).
        private func expectEntryKept(_ day: ScanDay, _ body: [String]) async throws {
            await settle(day)
            #expect(await stored(day) == body)
            #expect(try day.vault.journal.day(date: JournalTestVault.today) != nil, "the scan deleted the day")
            #expect(day.vault.store.cachedDay(JournalTestVault.today) != nil)
        }

        /// VERIFY-6134 B1, B2, B4: an empty day's preview is never written,
        /// a newline in it included. A scan that ends without Insert takes
        /// back its line and keeps the entry the line made.
        @Test(.timeLimit(.minutes(1)), arguments: JournalScanEnding.allCases)
        func an_empty_day_scans_in_a_block_and_keeps_only_an_empty_entry_without_insert(
            ending: JournalScanEnding
        ) async throws {
            let day = try await open()
            defer { day.window.isHidden = true }
            let view = try await scan(day)
            #expect(await stored(day) == [""], "the camera opens in the day's one empty line")

            preview(view, "Total\nmilk")
            try await Task.sleep(for: .milliseconds(100))
            #expect(await stored(day) == [""], "the preview reached the day")
            switch ending {
            case .cancel:
                cancel(view)
            case .resign:
                #expect(view.resignFirstResponder())
            case .background:
                NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
                NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
                try await Task.sleep(for: .milliseconds(100))
                #expect(await stored(day) == [""], "leaving the app wrote the preview")
                cancel(view)
            }

            try await expectEntryKept(day, [])
        }

        /// VERIFY-6134 B3: several lines on an empty day are literal
        /// paragraphs, one undo step, as in any block.
        @Test(.timeLimit(.minutes(1)))
        func insert_on_an_empty_day_writes_literal_paragraphs_as_one_undo_step() async throws {
            let day = try await open()
            defer { day.window.isHidden = true }
            let view = try await scan(day)

            preview(view, "Total\n- milk\n# head")
            view.unmarkText()

            await expectStored(day, ["Total", "- milk", "# head"])
            #expect(await blocks(day).map(\.kind) == ["paragraph", "paragraph", "paragraph"])
            #expect(day.session.history.undoable.count == 1)
            #expect(day.vault.store.cachedDay(JournalTestVault.today) != nil)
        }

        /// VERIFY-6134 C: a request the camera never answered, ended by the
        /// caret leaving, takes back the line made for it.
        @Test(.timeLimit(.minutes(1)), arguments: ["hello", nil] as [String?])
        func a_scan_that_ends_with_no_preview_takes_back_its_line(text: String?) async throws {
            let day = try await open(text)
            defer { day.window.isHidden = true }
            let view = try await scan(day)
            #expect(await stored(day) == (text.map { [$0, ""] } ?? [""]))

            #expect(view.resignFirstResponder())

            try await expectEntryKept(day, text.map { [$0] } ?? [])
        }

        /// VERIFY-6134 probe U: what the user typed in the scan's line while
        /// the camera never answered, as after Don't Allow, stays when the
        /// caret leaves: the typing lands before the line is read back.
        @Test(.timeLimit(.minutes(1)), arguments: ["hello", nil] as [String?])
        func typing_in_the_scan_line_survives_a_scan_with_no_preview(text: String?) async throws {
            let day = try await open(text)
            defer { day.window.isHidden = true }
            let view = try await scan(day)

            view.insertText("me")
            #expect(view.resignFirstResponder())

            try await expectEntryKept(day, (text.map { [$0] } ?? []) + ["me"])
        }

        /// VERIFY-6134 probe P: a peer's text that sync put in the scan's
        /// line, before the page re-read it, stays when the scan ends with
        /// no preview.
        @Test(.timeLimit(.minutes(1)), arguments: ["hello", nil] as [String?])
        func a_peers_text_in_the_scan_line_survives_a_scan_with_no_preview(text: String?) async throws {
            let day = try await open(text)
            defer { day.window.isHidden = true }
            let view = try await scan(day)
            let line = try #require(day.session.focusedBlockId)
            _ = try day.vault.journal.editDay(
                date: JournalTestVault.today, edit: .replaceText(blockId: line, text: "peer", base: "")
            )

            #expect(view.resignFirstResponder())

            try await expectEntryKept(day, (text.map { [$0] } ?? []) + ["peer"])
        }

        /// VERIFY-6134 finding 3: a scan the camera declines to start, as
        /// with camera access turned off after the menu drew, takes back
        /// the line made for it. The Simulator's camera always declines.
        @Test(.timeLimit(.minutes(1)), arguments: ["hello", nil] as [String?])
        func a_scan_the_camera_declines_takes_back_its_line(text: String?) async throws {
            let day = try await open(text)
            defer { day.window.isHidden = true }

            await day.page.scanText()

            await expectStored(day, text.map { [$0] } ?? [])
            try await expectEntryKept(day, text.map { [$0] } ?? [])
        }

        /// VERIFY-6134 probe N: a day whose entry synced here without its
        /// body draws no blocks. Scan text there writes nothing and never
        /// deletes the day, whose body is on other devices.
        @Test(.timeLimit(.minutes(1)))
        func a_day_whose_body_is_not_on_this_phone_is_never_scanned_into_or_deleted() async throws {
            let day = try await open("desktop wrote this", pulled: false)
            defer { day.window.isHidden = true }
            #expect(day.page.read.preview == .notPulled)
            #expect(!day.page.scansText, "the day's menu offers Scan text")
            day.session.cameraTextChecker = CameraScansText()

            await day.page.scanText()
            // A block that took the caret anyway: the scan ends with Cancel.
            try await Task.sleep(for: .milliseconds(200))
            if let view = views(BlockTextView.self, in: day.window).first(where: { $0.isFirstResponder }) {
                view.cameraAccess = { .notDetermined }
                view.beginCameraScan()
                preview(view, "Total")
                cancel(view)
            }
            await settle(day)

            let record = try #require(
                try day.vault.journal.day(date: JournalTestVault.today), "the scan deleted the day"
            )
            #expect(record.body == .notPulled, "the scan wrote into a body this phone does not have")
            #expect(day.vault.store.cachedDay(JournalTestVault.today) != nil)
        }

        @Test(.timeLimit(.minutes(1)), arguments: [true, false])
        func scan_text_on_a_day_with_text_adds_only_what_insert_keeps(inserting: Bool) async throws {
            let day = try await open("hello")
            defer { day.window.isHidden = true }
            let view = try await scan(day)
            #expect(await stored(day) == ["hello", ""], "the camera opens in a new line")

            preview(view, "Total")
            if inserting { view.unmarkText() } else { cancel(view) }

            await expectStored(day, inserting ? ["hello", "Total"] : ["hello"])
            #expect(day.session.history.undoable.count == (inserting ? 1 : 0))
        }
    }
}
