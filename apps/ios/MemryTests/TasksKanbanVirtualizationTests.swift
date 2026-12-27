import Foundation
import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

// Virtualization and interaction verification for `TaskKanbanBoard` and
// `KanbanColumnView`. Proves lazy vertical/horizontal materialization on large
// task boards inside a real `UIWindow` while keeping actions, fold limits, and
// drag/drop targets intact.

@MainActor
@Suite("Tasks kanban virtualization", .serialized)
struct TasksKanbanVirtualizationTests {
    @Test("KanbanColumnView virtualizes cards in a real UIWindow instead of mounting all 5,000 cards")
    func kanbanColumnVirtualizesLargeLane() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project("Scale")
        await vault.store.load()

        let column = KanbanColumn(id: "todo", title: "To Do", target: .statusType("todo"))
        let tasks = Self.makeTasks(count: 5_000, projectId: project)
        let lane = KanbanLane(column: column, tasks: tasks)
        let columns = [
            column,
            KanbanColumn(id: "in_progress", title: "In Progress", target: .statusType("in_progress")),
            KanbanColumn(id: "done", title: "Done", target: .statusType("done"))
        ]

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let host = UIHostingController(
            rootView: NavigationStack {
                KanbanColumnView(
                    store: vault.store,
                    lane: lane,
                    allColumns: columns,
                    onDrop: { _, _ in }
                )
                .frame(width: 320, height: 640)
            }
            .environment(TasksRouter())
        )
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        host.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
        host.view.layoutIfNeeded()

        let scrollViews = collectScrollViews(in: host.view)
        let verticalScroll = try #require(scrollViews.max { $0.contentSize.height < $1.contentSize.height })
        #expect(
            verticalScroll.contentSize.height > 10_000,
            "expected scrollable content height for 5,000 cards, got \(verticalScroll.contentSize.height)"
        )

        // Each materialized KanbanCardView installs backing subviews and
        // interactions. With LazyVStack only the visible viewport (+ prefetch)
        // mounts rather than all 5,000 cards (which crashes eager VStack).
        let subviewCount = countViews(in: verticalScroll)
        let interactionCount = countInteractions(in: verticalScroll)
        #expect(subviewCount > 0 && subviewCount < 250, "expected virtualized subviews (< 250), got \(subviewCount)")
        #expect(interactionCount < 250, "expected virtualized interactions (< 250), got \(interactionCount)")
    }

    @Test("TaskKanbanBoard renders lanes, preserves drop/add/move actions, and resets collapsed title")
    func boardRendersAndKeepsActionsIntact() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project("Board")
        let openId = try vault.task("[agent] board open", project: project)
        let doneIds = try (0 ..< 7).map { i -> String in
            let id = try vault.task("[agent] board done \(i)", project: project)
            _ = try vault.tasks.complete(id: id, localNow: vault.store.localNow())
            return id
        }
        vault.store.setKanbanMode(.canonical)
        await vault.store.load()

        let lanes = vault.store.kanbanLanes()
        #expect(lanes.count == 3)
        #expect(lanes.first { $0.id == "done" }?.tasks.count == doneIds.count)
        #expect(KanbanColumnView.maxVisibleDone == 5)

        var collapsed = true
        let binding = Binding(get: { collapsed }, set: { collapsed = $0 })
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let host = UIHostingController(
            rootView: NavigationStack {
                TaskKanbanBoard(store: vault.store, titleCollapsed: binding) {
                    Text("Tasks")
                }
            }
            .environment(TasksRouter())
        )
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }

        host.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
        host.view.layoutIfNeeded()

        #expect(!collapsed, "TaskKanbanBoard should reset titleCollapsed on appear")

        // Moving and adding through the store remain intact.
        let inProgress = try #require(lanes.first { $0.id == "in_progress" }?.column)
        #expect(await vault.store.kanbanMove(taskId: openId, to: inProgress))
        #expect(vault.store.items[openId]?.statusType == "in_progress")

        let todo = try #require(lanes.first { $0.id == "todo" }?.column)
        #expect(await vault.store.kanbanAdd(title: "[agent] quick added", to: todo))
        #expect(vault.store.ordered.contains { $0.title == "[agent] quick added" })
    }

    @Test("full TaskKanbanBoard virtualizes 5,000 tasks in compact iPhone SE portrait and landscape viewports")
    func fullBoardVirtualizes5000TasksInConstrainedViewports() async throws {
        let vault = try TasksTestVault()
        let projectId = try vault.project("Scale Board")
        let templateId = try vault.task("Scale card 0", project: projectId)

        // Bulk-clone 4,999 real tasks + sync_items rows in one SQLite CTE transaction.
        let dbPath = vault.directory.appendingPathComponent(VaultFiles.dataDatabaseName).path
        let sql = """
        BEGIN TRANSACTION;
        WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 4999)
        INSERT INTO tasks (id, title, project_id, status_id, priority, position, created_at, modified_at)
        SELECT 'scale-' || n, 'Scale card ' || n, t.project_id, t.status_id, n % 5, n, t.created_at, t.modified_at
        FROM seq CROSS JOIN tasks t WHERE t.id = '\(templateId)';
        WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 4999)
        INSERT INTO sync_items (item_type, item_id, payload, payload_state, clock, field_clocks, updated_at)
        SELECT 'task', 'scale-' || n,
               json_set(s.payload, '$.title', 'Scale card ' || n, '$.position', n, '$.priority', n % 5),
               s.payload_state, s.clock, s.field_clocks, s.updated_at
        FROM seq CROSS JOIN sync_items s WHERE s.item_type = 'task' AND s.item_id = '\(templateId)';
        COMMIT;
        """
        try execute(sql, in: dbPath)

        vault.store.setKanbanMode(.canonical)
        await vault.store.load()

        let lanes = vault.store.kanbanLanes()
        #expect(lanes.first { $0.id == "todo" }?.tasks.count == 5_000)

        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let viewports: [(name: String, size: CGSize, vertical: UserInterfaceSizeClass, minScrollHeight: CGFloat)] = [
            ("iPhone SE portrait", CGSize(width: 375, height: 667), .regular, 200),
            ("iPhone SE landscape", CGSize(width: 667, height: 375), .compact, 140)
        ]

        for viewport in viewports {
            var collapsed = false
            let binding = Binding(get: { collapsed }, set: { collapsed = $0 })
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(origin: .zero, size: viewport.size)
            let host = UIHostingController(
                rootView: NavigationStack {
                    TaskKanbanBoard(store: vault.store, titleCollapsed: binding) {
                        Text("Tasks")
                            .font(.largeTitle.bold())
                    }
                }
                .environment(\.horizontalSizeClass, .compact)
                .environment(\.verticalSizeClass, viewport.vertical)
                .environment(TasksRouter())
            )
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer {
                window.isHidden = true
                window.rootViewController = nil
            }

            host.view.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(60))
            host.view.layoutIfNeeded()

            let scrollViews = collectScrollViews(in: host.view)
            let verticalScroll = try #require(
                scrollViews.max { $0.contentSize.height < $1.contentSize.height },
                "missing vertical column ScrollView for \(viewport.name)"
            )
            #expect(
                verticalScroll.frame.height >= viewport.minScrollHeight,
                "\(viewport.name): column ScrollView height \(verticalScroll.frame.height) < \(viewport.minScrollHeight)"
            )
            #expect(
                verticalScroll.contentSize.height > 10_000,
                "\(viewport.name): expected scrollable 5,000-card height, got \(verticalScroll.contentSize.height)"
            )
            let subviews = countViews(in: host.view)
            #expect(subviews < 250, "\(viewport.name): expected virtualized subviews (< 250), got \(subviews)")
            if viewport.vertical == .compact {
                #expect(collapsed, "compact vertical height should collapse board header into nav bar")
            }
        }
    }

    static func makeTasks(count: Int, projectId: String) -> [TaskItem] {
        (0 ..< count).map { index in
            TaskItem(
                id: "task-\(index)",
                title: "Virtual card \(index)",
                description: nil,
                projectId: projectId,
                statusId: "status-todo",
                parentId: nil,
                priority: Int64(index % 5),
                position: Int64(index),
                dueDate: nil,
                dueTime: nil,
                startDate: nil,
                repeat: nil,
                isRepeating: false,
                repeatFrom: nil,
                sourceNoteId: nil,
                completedAt: nil,
                archivedAt: nil,
                tags: [],
                linkedNoteIds: [],
                linkedCanvasIds: [],
                createdAt: "2026-01-14T12:00:00Z",
                modifiedAt: "2026-01-14T12:00:00Z",
                statusType: "todo",
                isDone: false
            )
        }
    }

    private func collectScrollViews(in root: UIView) -> [UIScrollView] {
        var found: [UIScrollView] = []
        if let sv = root as? UIScrollView { found.append(sv) }
        for child in root.subviews {
            found.append(contentsOf: collectScrollViews(in: child))
        }
        return found
    }

    private func countViews(in root: UIView) -> Int {
        1 + root.subviews.reduce(0) { $0 + countViews(in: $1) }
    }

    private func countInteractions(in root: UIView) -> Int {
        root.interactions.count + root.subviews.reduce(0) { $0 + countInteractions(in: $1) }
    }
}
