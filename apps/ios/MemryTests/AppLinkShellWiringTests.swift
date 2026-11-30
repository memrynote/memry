import Foundation
import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

extension KeyWindowSuites {
    @MainActor
    @Suite("AppLink shell wiring")
    struct AppLinkShellWiringTests {
        @MainActor
        @Observable
        fileprivate final class ModalState {
            var showsMenu = true
            var showsSearch = false
            var capturing = false
            var handoffMissing: HandoffMissing?
        }

        private struct ModalHost: View {
            let tasks: TasksRouter
            let journal: JournalRouter
            let inbox: InboxRouter
            let capture: QuickCapture
            @Bindable var state: ModalState
            let onCaptureAppear: () -> Void
            let onSearchAppear: () -> Void

            var body: some View {
                Color.clear
                    .sheet(isPresented: $state.showsMenu) { Text("Menu") }
                    .sheet(isPresented: $state.capturing) {
                        Text("Capture").onAppear(perform: onCaptureAppear)
                    }
                    .sheet(isPresented: $state.showsSearch) {
                        Text("Search").onAppear(perform: onSearchAppear)
                    }
                    .appLinkRouting(
                        tasks: tasks,
                        journal: journal,
                        inbox: inbox,
                        showsMenu: $state.showsMenu,
                        showsSearch: $state.showsSearch,
                        capturing: $state.capturing,
                        handoffMissing: $state.handoffMissing,
                        openSearch: { state.showsSearch = true },
                        newNote: {}
                    )
                    .environment(\.handoffVaultId, "vault-test")
                    .environment(\.vaultSettingsReady, true)
                    .environment(\.quickCapture, capture)
            }
        }

        private func settle(_ condition: () -> Bool) async throws {
            for _ in 0 ..< 80 where !condition() {
                try await Task.sleep(for: .milliseconds(50))
            }
        }

        @Test func opening_capture_or_search_while_another_shell_sheet_is_up_presents_the_target_sheet() async throws {
            let vault = try TasksTestVault()
            let capture = QuickCapture(
                vault: vault.vault,
                secureStore: TaskTestKeychain(),
                tasks: vault.store,
                inbox: nil,
                browse: nil
            )
            let tasks = TasksRouter()
            let journal = JournalRouter(today: "2099-06-15")
            let inbox = InboxRouter()
            let state = ModalState()
            var captureAppeared = 0
            var searchAppeared = 0

            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
            window.rootViewController = UIHostingController(rootView: ModalHost(
                tasks: tasks,
                journal: journal,
                inbox: inbox,
                capture: capture,
                state: state,
                onCaptureAppear: { captureAppeared += 1 },
                onSearchAppear: { searchAppeared += 1 }
            ))
            window.makeKeyAndVisible()
            defer {
                _ = AppLinks.shared.take()
                window.isHidden = true
            }

            try await settle { PresentingWindow.isPresenting(over: window) }
            #expect(PresentingWindow.isPresenting(over: window))

            AppLinks.shared.request(AppLink(destination: .capture(kind: .task)))
            try await settle { captureAppeared == 1 && PresentingWindow.isPresenting(over: window) }
            #expect(!state.showsMenu)
            #expect(state.capturing)
            #expect(captureAppeared == 1)
            #expect(PresentingWindow.isPresenting(over: window))
            #expect(capture.homeDraft.kind == .task)

            AppLinks.shared.request(AppLink(destination: .search))
            try await settle { searchAppeared == 1 && PresentingWindow.isPresenting(over: window) }
            #expect(!state.capturing)
            #expect(state.showsSearch)
            #expect(searchAppeared == 1)
            #expect(PresentingWindow.isPresenting(over: window))
        }

        @Test func kanban_mode_on_regular_width_pops_task_pushed_over_board_on_list_links() async throws {
            let vault = try TasksTestVault()
            vault.store.state.tab = .all
            vault.store.setViewMode(.kanban)
            #expect(vault.store.showsKanban)

            let router = TasksRouter()
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 1366, height: 1024)
            window.rootViewController = UIHostingController(
                rootView: TasksRootView(store: vault.store)
                    .environment(router)
                    .environment(\.horizontalSizeClass, .regular)
                    .environment(\.verticalSizeClass, .regular)
            )
            window.makeKeyAndVisible()
            defer { window.isHidden = true }

            try await settle { vault.store.result != nil && router.tasksSplit }
            #expect(router.tasksSplit)
            #expect(vault.store.showsKanban)

            router.path = [.task("t-1")]
            router.openProject("p-1")
            #expect(router.path == [.project("p-1")])

            router.path = [.task("t-1")]
            router.openTasks()
            #expect(router.path.isEmpty)

            router.path = [.task("t-1")]
            router.openTab(.all)
            #expect(router.path.isEmpty)

            router.path = [.task("t-1")]
            router.openSavedFilter("f-1")
            #expect(router.path.isEmpty)

            router.path = [.task("t-1")]
            router.newTask()
            #expect(router.path.isEmpty)
        }

        @Test func queued_tab_request_drains_when_store_recovers_from_initial_load_failure() async throws {
            let vault = try TasksTestVault()
            let database = vault.directory.appendingPathComponent(VaultFiles.dataDatabaseName).path
            try execute("""
                CREATE TRIGGER fail_initial_inbox BEFORE INSERT ON projects
                BEGIN SELECT RAISE(ABORT, 'injected'); END;
                """, in: database)

            let router = TasksRouter()
            // Already on Tasks, so the link's tab switch triggers no refresh.
            router.selectedTab = .tasks
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
            window.rootViewController = UIHostingController(
                rootView: TasksRootView(store: vault.store).environment(router)
            )
            window.makeKeyAndVisible()
            defer { window.isHidden = true }

            try await settle { vault.store.failure != nil && !vault.store.isLoading }
            #expect(vault.store.result == nil)

            router.openTab(.tomorrow)
            try await Task.sleep(for: .milliseconds(100))
            #expect(router.requestedTab == .tomorrow)
            #expect(vault.store.state.tab != .tomorrow)

            try execute("DROP TRIGGER fail_initial_inbox;", in: database)
            await vault.store.refresh()

            try await settle { vault.store.state.tab == .tomorrow && router.requestedTab == nil }
            #expect(vault.store.state.tab == .tomorrow)
            #expect(router.requestedTab == nil)
        }
    }
}
