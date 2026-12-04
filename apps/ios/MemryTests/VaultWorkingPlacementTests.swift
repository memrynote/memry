import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

// #6680. "Looking for your vaults" and "Opening <vault>" are the only thing on
// their screen, so they sit in the middle of the window instead of hanging
// from the top. The frames are read from a real hosted `VaultListView`, on the
// window sizes of an iPad Pro 13" in both orientations and an iPhone 17.

extension KeyWindowSuites {
    @MainActor
    @Suite("Vault wait placement")
    struct VaultWorkingPlacementTests {
        nonisolated private static let windows: [CGSize] = [
            CGSize(width: 1032, height: 1376),
            CGSize(width: 1376, height: 1032),
            CGSize(width: 402, height: 874)
        ]

        @Test(arguments: windows)
        func looking_for_your_vaults_is_centred(window size: CGSize) async throws {
            let model = VaultSelectionViewModel(
                registry: Registry(answer: nil),
                opener: SharedVaultOpener(inner: HangingOpener()),
                snapshot: isolatedSnapshot()
            )
            try await expectCentred(model, in: size)
            #expect(model.phase == .loading)
        }

        @Test(arguments: windows)
        func opening_a_vault_is_centred(window size: CGSize) async throws {
            let vault = VaultSummary(id: "work", name: "Work")
            let model = VaultSelectionViewModel(
                registry: Registry(answer: [vault]),
                opener: SharedVaultOpener(inner: HangingOpener()),
                snapshot: isolatedSnapshot()
            )
            try await expectCentred(model, in: size, until: { model.phase == .opening(vault) })
            #expect(model.phase == .opening(vault))
        }

        /// The spinner and its caption are one group, centred as a group: the
        /// spinner sits above the centre by about half the caption, and a
        /// screen that hung it from the top would be hundreds of points off.
        private func expectCentred(
            _ model: VaultSelectionViewModel,
            in size: CGSize,
            until ready: () -> Bool = { true },
            sourceLocation: SourceLocation = #_sourceLocation
        ) async throws {
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(origin: .zero, size: size)
            let host = UIHostingController(rootView: VaultListView(model: model))
            host.safeAreaRegions = []
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer { window.isHidden = true }

            var spinner: UIActivityIndicatorView?
            for _ in 0 ..< 80 where spinner == nil || !ready() {
                try await Task.sleep(for: .milliseconds(25))
                spinner = Self.indicator(in: window)
            }
            let frame = try #require(spinner).convert(#require(spinner).bounds, to: nil)
            #expect(abs(frame.midX - size.width / 2) <= 1, sourceLocation: sourceLocation)
            #expect(abs(frame.midY - size.height / 2) <= 40, sourceLocation: sourceLocation)
        }

        private static func indicator(in view: UIView) -> UIActivityIndicatorView? {
            (view as? UIActivityIndicatorView) ?? view.subviews.lazy.compactMap(indicator).first
        }

        /// A registry that lists `answer`, or never answers with nil, so the
        /// screen stays in the phase under test.
        private struct Registry: VaultRegistry {
            let answer: [VaultSummary]?

            func vaults() async throws -> [VaultSummary] {
                if let answer { return answer }
                try await Task.sleep(for: .seconds(3600))
                return []
            }
        }

        private struct HangingOpener: VaultOpening {
            func open(_ vaultId: String) async throws -> Vault {
                try await Task.sleep(for: .seconds(3600))
                return Vault(noHandle: Vault.NoHandle())
            }
        }
    }
}
