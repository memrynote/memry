import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

// #6703. A cold iPad launch can read a note for longer than the restore's
// moment of patience. The saved offset waits for the page to load, then lands,
// in a real hosted scroll view.

extension KeyWindowSuites {
    @MainActor
    @Suite("Scroll restoration")
    struct ScrollRestorationTests {
        @Test func a_page_that_loads_slowly_reopens_at_its_saved_offset() async throws {
            let defaults = try #require(UserDefaults(suiteName: "scroll-restoration-\(UUID().uuidString)"))
            let snapshot = LaunchSnapshot(defaults: defaults)
            snapshot.vaultOpened(VaultSummary(id: "v6703", name: nil))
            snapshot.setScroll("note.n6703", 600)

            let page = SlowPage()
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            let host = UIHostingController(rootView: SlowPageView(page: page, snapshot: snapshot).ignoresSafeArea())
            host.safeAreaRegions = []
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer { window.isHidden = true }

            // Still reading the note past the old fixed two-second give-up.
            try await Task.sleep(for: .seconds(3))
            page.loaded = true

            let scroll = try #require(scrollView(in: window))
            var offset: CGFloat { scroll.contentOffset.y + scroll.adjustedContentInset.top }
            for _ in 0 ..< 50 where abs(offset - 600) >= 2 {
                try await Task.sleep(for: .milliseconds(100))
            }
            #expect(abs(offset - 600) < 2, "reopened at \(offset)")
        }

        private func scrollView(in view: UIView) -> UIScrollView? {
            if let scroll = view as? UIScrollView { return scroll }
            return view.subviews.lazy.compactMap { scrollView(in: $0) }.first
        }
    }
}

@MainActor @Observable
private final class SlowPage {
    var loaded = false
}

private struct SlowPageView: View {
    let page: SlowPage
    let snapshot: LaunchSnapshot

    var body: some View {
        ScrollView {
            if page.loaded {
                Color.clear.frame(height: 3_000)
            } else {
                Text("Reading this note")
            }
        }
        .restoresScroll("note.n6703", ready: page.loaded, in: snapshot)
    }
}
