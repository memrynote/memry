import MemryCore
import SwiftUI
import Synchronization
import Testing
import UIKit

@testable import Memry

// #6758. A note whose cover ref is an http(s) URL draws its picture with a
// fill-aspect `AsyncImage`. Its proposed fill width widened the band and the
// page's VStack past the screen, so the title, the body and the credit chip
// started left of the leading edge. The frames are read from a real hosted
// page: the band and a body line on an iPhone 17 window, after the picture
// has loaded.

extension KeyWindowSuites {
    @MainActor
    @Suite("Remote cover width")
    struct NoteCoverRemoteWidthTests {
        private let window = CGSize(width: 402, height: 874)

        @Test func a_remote_cover_lays_the_page_out_at_the_screen_width() async throws {
            let json = #"{"ref":"https://cover-6758.test/wide.png"}"#
            let cover = try #require(NoteCoverValue.of(json))
            let frames = Mutex<Frames>(Frames())
            CoverImageServer.reset()
            URLProtocol.registerClass(CoverImageServer.self)
            defer { URLProtocol.unregisterClass(CoverImageServer.self) }

            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let host = UIWindow(windowScene: scene)
            host.frame = CGRect(origin: .zero, size: window)
            let page = VStack(alignment: .leading, spacing: 0) {
                NoteCoverBand(
                    cover: cover,
                    noteId: "n1",
                    reader: ScriptedAttachments(blocks: [], bindings: [:]),
                    filler: nil,
                    reachability: nil
                )
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { rect in
                    frames.withLock { $0.band = rect }
                }
                Text("Paragraph 1")
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { rect in
                        frames.withLock { $0.body = rect }
                    }
            }
            let controller = UIHostingController(rootView: page)
            controller.safeAreaRegions = []
            host.rootViewController = controller
            host.makeKeyAndVisible()
            defer { host.isHidden = true }

            // Wait for the picture to be served, then for it to be laid out.
            for _ in 0 ..< 120 where !CoverImageServer.served { try await Task.sleep(for: .milliseconds(25)) }
            try #require(CoverImageServer.served)
            try await Task.sleep(for: .milliseconds(500))

            let seen = frames.withLock { $0 }
            #expect(seen.band.minX == 0)
            #expect(seen.band.width == window.width)
            #expect(seen.body.minX == 0)
            #expect(seen.body.maxX <= window.width)
        }

        private struct Frames {
            var band = CGRect.zero
            var body = CGRect.zero
        }
    }
}

/// Answers every request to `cover-6758.test` with a 1200 x 600 picture.
private final class CoverImageServer: URLProtocol, @unchecked Sendable {
    private static let state = Mutex(false)

    static var served: Bool { state.withLock { $0 } }
    static func reset() { state.withLock { $0 = false } }

    // swiftlint:disable static_over_final_class
    override class func canInit(with request: URLRequest) -> Bool {
        request.url?.host == "cover-6758.test"
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    // swiftlint:enable static_over_final_class

    override func startLoading() {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let data = UIGraphicsImageRenderer(size: CGSize(width: 1200, height: 600), format: format).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 1200, height: 600))
        }
        let response = HTTPURLResponse(
            url: request.url ?? URL(fileURLWithPath: "/"),
            statusCode: 200,
            httpVersion: nil,
            headerFields: ["Content-Type": "image/png"]
        )
        if let response { client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed) }
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
        Self.state.withLock { $0 = true }
    }

    override func stopLoading() {}
}
