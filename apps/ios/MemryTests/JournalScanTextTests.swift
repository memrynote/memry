//
//  JournalScanTextTests.swift
//  #6120, REVIEW-6134, VERIFY-6134: Scan text into a journal day, on a real
//  day page in a window. The camera runs only in a block
//  (`BlockTextView`), an empty day's too, and the day is written only
//  through Insert. A scan that ends any other way leaves the day as it
//  was: no entry made for an empty day, no empty line left at the end of
//  one with text.
//

import Foundation
import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

extension KeyWindowSuites {
    @MainActor
    @Suite("Journal Scan text", .serialized)
    struct JournalScanTextTests {
        private struct Day {
            let vault: JournalTestVault
            let page: JournalDayPageModel
            let window: UIWindow
            @MainActor var session: EditorSession { page.editor.session }
        }

        /// Today's page in a window, its body holding `text` when given.
        private func open(_ text: String? = nil) async throws -> Day {
            let vault = try JournalTestVault()
            let context = JournalVaultContext(
                reader: CoreNotesReader(vault: vault.vault, executor: CoreExecutor()),
                filler: nil, writer: nil, editor: nil, metadataWriter: nil, search: nil, noteTasks: nil
            )
            vault.store.context = context
            await vault.store.loadDay(JournalTestVault.today)
            let page = JournalDayPageModel(store: vault.store, date: JournalTestVault.today, context: context)
            await page.load()
            if let text { #expect(await page.writeFirstLine(text)) }
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: JournalDayPage(
                store: vault.store, date: JournalTestVault.today, model: page, isShown: true, open: { _ in },
                titleCollapsed: .constant(false), fog: .constant(nil)
            ))
            window.makeKeyAndVisible()
            // The page drawn and its first reads done, as when its menu is tapped.
            await until { !views(UITextView.self, in: window).isEmpty }
            return Day(vault: vault, page: page, window: window)
        }

        private func views<T: UIView>(_ type: T.Type, in window: UIWindow) -> [T] {
            func all(_ view: UIView) -> [T] { ((view as? T).map { [$0] } ?? []) + view.subviews.flatMap(all) }
            return window.rootViewController?.view.map(all) ?? []
        }

        private func until(_ condition: () -> Bool) async {
            for _ in 0 ..< 300 where !condition() {
                try? await Task.sleep(for: .milliseconds(20))
            }
        }

        /// Scan text from the day's menu: the block that takes the caret,
        /// with the camera asked of it as UIKit's `captureTextFromCamera`
        /// asks (the Simulator has no camera).
        private func scan(_ day: Day) async throws -> BlockTextView {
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
            block.cameraAuthorized = { true }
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

        private func blocks(_ day: Day) async -> [Block] {
            (try? await day.page.bridge.blocks(id: day.page.read.route.id)) ?? []
        }

        private func stored(_ day: Day) async -> [String] {
            await blocks(day).map { $0.inline.map(\.text).joined() }
        }

        private func expectStored(_ day: Day, _ body: [String]) async {
            for _ in 0 ..< 300 where await stored(day) != body {
                try? await Task.sleep(for: .milliseconds(20))
            }
            #expect(await stored(day) == body)
        }

        /// The day has no entry: none read, and none marked on the rail.
        private func expectNoEntry(_ day: Day) async {
            await until { day.vault.store.cachedDay(JournalTestVault.today) == nil }
            #expect(day.vault.store.cachedDay(JournalTestVault.today) == nil, "the scan left an entry")
            let month = await day.vault.store.loadMonth(year: 2099, month: 6)
            #expect(month?.days.first { $0.date == JournalTestVault.today }?.hasEntry == false)
            #expect(await stored(day).isEmpty)
        }

        enum Ending: String, CaseIterable {
            /// UIKit's Cancel, its preview emptied first.
            case cancel
            /// The caret leaves the block (B1): UIKit's own resign keeps
            /// marked text, so the block ends the scan first.
            case resign
            /// The app resigns, then goes to the background (B4); UIKit
            /// cancels the camera after.
            case background
        }

        /// VERIFY-6134 B1, B2, B4: an empty day's preview is never written,
        /// a newline in it included, and a scan that ends without Insert
        /// leaves the day without an entry.
        @Test(.timeLimit(.minutes(1)), arguments: Ending.allCases)
        func an_empty_day_scans_in_a_block_and_keeps_no_entry_without_insert(ending: Ending) async throws {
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

            await expectNoEntry(day)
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
        func a_scan_that_ends_with_no_preview_leaves_the_day_as_it_was(text: String?) async throws {
            let day = try await open(text)
            defer { day.window.isHidden = true }
            let view = try await scan(day)
            #expect(await stored(day) == (text.map { [$0, ""] } ?? [""]))

            #expect(view.resignFirstResponder())

            if let text { await expectStored(day, [text]) } else { await expectNoEntry(day) }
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
