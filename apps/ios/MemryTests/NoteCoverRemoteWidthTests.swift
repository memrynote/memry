import Foundation
import MemryCore
import Network
import SwiftUI
import Synchronization
import Testing
import UIKit

@testable import Memry

// #6758. A note whose cover ref is an http(s) URL draws its picture with a
// fill-aspect `AsyncImage`, whose fill width widened the page past the
// screen: the title, the body and the credit chip started left of the
// leading edge. This opens the real note page over the real core on an
// iPhone 17 window and reads where the body's first row lands once the
// picture has loaded. The picture comes from an HTTP server on 127.0.0.1,
// because `AsyncImage` does not consult a registered `URLProtocol`.

extension KeyWindowSuites {
    @MainActor
    @Suite("Remote cover width")
    struct NoteCoverRemoteWidthTests {
        @Test(.timeLimit(.minutes(1)))
        func a_remote_cover_lays_the_page_out_at_the_screen_width() async throws {
            let server = try CoverImageServer()
            defer { server.stop() }
            let vault = try TasksTestVault()
            let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
            let noteId = try writer.create(title: "Wide cover", folderPath: nil)
            let blockId = UUID().uuidString.lowercased()
            _ = try writer.editBlock(
                noteId: noteId,
                edit: .insertBlock(kind: "paragraph", afterBlockId: nil, text: "Paragraph 1", newBlockId: blockId)
            )
            try writer.setCover(id: noteId, url: "http://127.0.0.1:\(server.port)/wide.png", offsetY: 0.5)

            let reader = CoreNotesReader(vault: vault.vault, executor: .shared)
            let editor = CoreBlockEditor(vault: vault.vault, store: TaskTestKeychain(), executor: .shared)
            let model = NoteReadViewModel(route: NoteRoute(id: noteId), reader: reader)
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            window.rootViewController = UIHostingController(
                // In a navigation stack, as the app opens a note: the band
                // then reaches under the bar, and the page widened (#6758).
                rootView: NavigationStack { NoteReadView(model: model, editor: editor) }
            )
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            func row() -> BlockTextView? {
                func all(_ view: UIView) -> [BlockTextView] {
                    ((view as? BlockTextView).map { [$0] } ?? []) + view.subviews.flatMap(all)
                }
                return all(window).first { $0.accessibilityIdentifier == "note.block.\(blockId)" }
            }

            // Wait for the picture to be served, then for it to be laid out.
            for _ in 0 ..< 400 where !(server.served && row() != nil) {
                try await Task.sleep(for: .milliseconds(25))
            }
            try #require(server.served, "the cover was never fetched")
            try await Task.sleep(for: .milliseconds(500))
            window.layoutIfNeeded()

            let view = try #require(row(), "the body has no row")
            let frame = view.convert(view.bounds, to: window)
            // The body keeps the page's gutters, as it does under no cover.
            let gutter = Tokens.Space.screenInline
            #expect(frame.minX == gutter, "the body starts at \(frame.minX)")
            #expect(frame.maxX == window.bounds.width - gutter, "the body ends at \(frame.maxX)")
        }
    }
}

/// An HTTP server on loopback that answers every request with a 1200 x 600
/// picture.
private final class CoverImageServer: @unchecked Sendable {
    private let listener: NWListener
    private let sent = Mutex(false)
    private(set) var port: UInt16 = 0

    var served: Bool { sent.withLock { $0 } }

    init() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let png = UIGraphicsImageRenderer(size: CGSize(width: 1200, height: 600), format: format).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 1200, height: 600))
        }
        let head = "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n"
            + "Content-Length: \(png.count)\r\nConnection: close\r\n\r\n"
        let response = Data(head.utf8) + png

        listener = try NWListener(using: .tcp, on: .any)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { state in
            if case .ready = state { ready.signal() }
        }
        listener.newConnectionHandler = { [weak self] connection in
            connection.start(queue: .global())
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { _, _, _, _ in
                connection.send(content: response, completion: .contentProcessed { _ in
                    self?.sent.withLock { $0 = true }
                    connection.cancel()
                })
            }
        }
        listener.start(queue: .global())
        guard ready.wait(timeout: .now() + 20) == .success, let bound = listener.port else {
            throw CocoaError(.featureUnsupported)
        }
        port = bound.rawValue
    }

    func stop() { listener.cancel() }
}
