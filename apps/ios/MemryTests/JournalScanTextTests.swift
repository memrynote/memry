//
//  JournalScanTextTests.swift
//  #6120, REVIEW-6134: Scan text into a journal day writes the day only
//  through Insert. A Cancel leaves the day as it was: no entry made for an
//  empty day, no empty line left at the end of one with text.
//

import Foundation
import MemryCore
import Testing
import UIKit

@testable import Memry

@MainActor
@Suite("Journal Scan text", .serialized)
struct JournalScanTextTests {
    private func page(_ vault: JournalTestVault) -> JournalDayPageModel {
        let context = JournalVaultContext(
            reader: CoreNotesReader(vault: vault.vault, executor: CoreExecutor()),
            filler: nil, writer: nil, editor: nil, metadataWriter: nil, search: nil, noteTasks: nil
        )
        vault.store.context = context
        let page = JournalDayPageModel(store: vault.store, date: JournalTestVault.today, context: context)
        page.editor.session.model = page.editor
        page.editor.session.reload = { await page.read.reload() }
        page.editor.session.blocks = { page.read.blocks }
        return page
    }

    private func body(_ page: JournalDayPageModel) async throws -> [String] {
        let blocks = try await page.bridge.blocks(id: page.read.route.id) ?? []
        return blocks.map { $0.inline.map(\.text).joined() }
    }

    /// Every queued write landed, including ones a write queued.
    private func settle(_ session: EditorSession) async {
        var last: Task<Void, Never>?
        while let tail = session.tail, tail != last {
            last = tail
            await tail.value
        }
    }

    @Test func scan_text_on_an_empty_day_makes_no_entry() async throws {
        let vault = try JournalTestVault()
        let page = page(vault)
        await page.load()

        await page.scanText()

        #expect(page.firstLineScans == 1, "the first line's field takes the scan")
        #expect(vault.store.cachedDay(JournalTestVault.today) == nil)
        #expect(try await body(page).isEmpty)
    }

    @Test(arguments: [true, false])
    func scan_text_on_a_day_with_text_adds_only_what_insert_keeps(inserting: Bool) async throws {
        let vault = try JournalTestVault()
        let page = page(vault)
        await page.load()
        #expect(await page.writeFirstLine("hello"))

        await page.scanText()
        let session = page.editor.session
        let lineId = try #require(session.scanOnFocus)
        let line = try #require(page.read.blocks.first { $0.id == lineId })
        #expect(try await body(page) == ["hello", ""], "the camera opens in a new line")

        let style = BlockText.Style(font: .systemFont(ofSize: 17), ink: .label, titleExists: nil)
        let field = BlockField(block: line, session: session, style: style, alignment: .natural)
        field.render()
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true }
        window.frame = CGRect(x: 0, y: 0, width: 400, height: 200)
        window.rootViewController = UIViewController()
        field.textView.delegate = field
        field.textView.frame = CGRect(x: 0, y: 40, width: 400, height: 60)
        window.rootViewController?.view.addSubview(field.textView)
        window.makeKeyAndVisible()
        #expect(field.textView.becomeFirstResponder())

        // The Simulator has no camera: the scan starts as UIKit's would.
        field.textView.beginCameraScan()
        field.textView.setMarkedText("Total", selectedRange: NSRange(location: 5, length: 0))
        if !inserting { field.textView.setMarkedText("", selectedRange: NSRange()) }
        field.textView.unmarkText()
        await settle(session)

        #expect(try await body(page) == (inserting ? ["hello", "Total"] : ["hello"]))
        #expect(session.history.undoable.count == (inserting ? 1 : 0))
    }
}
