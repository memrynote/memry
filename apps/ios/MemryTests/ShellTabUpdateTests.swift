import Observation
import SwiftUI
import Testing
import UIKit

@testable import Memry

// The iPad shell redrawn while a page is shown, as a sync pass redraws it
// after each slash command. A search tab declared before the pages put
// UIKit's tab list one ahead of its view controllers, so each redraw selected
// the page before the shown one and then the shown one again: the shown page
// left its window and came back, which redrew the tabs again. A note's caret
// and keys went with it, and the keyboard flickered until the app closed.

extension KeyWindowSuites {
    @MainActor
    @Suite("Shell tab updates")
    struct ShellTabUpdateTests {
        @Test(.timeLimit(.minutes(1)))
        func a_redrawn_shell_keeps_the_shown_page_in_its_window() async throws {
            let probe = WindowMoves()
            let shell = ShellRedraws()
            let controller = UIHostingController(rootView: Shell(shell: shell, probe: probe))
            // The sidebar-adaptable shell with its search tab.
            controller.traitOverrides.horizontalSizeClass = .regular
            controller.traitOverrides.verticalSizeClass = .regular
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 1024, height: 1366)
            window.rootViewController = controller
            window.makeKeyAndVisible()
            defer { window.isHidden = true }

            for _ in 0 ..< 200 where probe.shown == 0 {
                try await Task.sleep(for: .milliseconds(25))
            }
            try #require(probe.shown > 0, "no page was shown")
            try await Task.sleep(for: .milliseconds(500))
            probe.moves = 0

            for _ in 0 ..< 3 {
                shell.count += 1
                try await Task.sleep(for: .milliseconds(300))
            }
            #expect(probe.moves == 0, "pages moved in or out of the window \(probe.moves) times")
        }
    }
}

/// What makes the shell redraw: its parent's state.
@MainActor
@Observable
private final class ShellRedraws {
    var count = 0
}

/// Every page's view moving into or out of a window.
@MainActor
private final class WindowMoves {
    var shown = 0
    var moves = 0
}

private struct Shell: View {
    let shell: ShellRedraws
    let probe: WindowMoves

    var body: some View {
        VaultTabsView(
            switchVault: nil, vaultName: "Vault \(shell.count)", settings: nil,
            notes: { PageProbe(probe: probe) }, tasks: { PageProbe(probe: probe) },
            journal: { PageProbe(probe: probe) }, more: { PageProbe(probe: probe) }
        )
    }
}

private struct PageProbe: UIViewRepresentable {
    let probe: WindowMoves

    func makeUIView(context: Context) -> ProbeView {
        let view = ProbeView()
        view.probe = probe
        return view
    }

    func updateUIView(_ view: ProbeView, context: Context) {}
}

private final class ProbeView: UIView {
    var probe: WindowMoves?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard let probe else { return }
        probe.moves += 1
        if window != nil { probe.shown += 1 }
    }
}
