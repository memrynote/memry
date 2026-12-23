import Foundation
import Testing

@testable import Memry

// #4932. The widget outbox and the checkbox intent through real files in a
// temporary app group: an action is whole on disk before the widget draws it,
// its file format is a contract with every later build, and a tap writes no
// vault text.

private let tappedAt = Date(timeIntervalSince1970: 1_800_000_000.25)

func outboxRow(_ title: String?, done: Bool = false, openSubtasks: Bool = false) -> TasksSnapshot.Row {
    TasksSnapshot.Row(
        title: title, priority: 1, dueDate: "2027-01-15", dueTime: nil, isDone: done, isRepeating: false,
        hasOpenSubtasks: openSubtasks, projectId: "p", projectColor: nil, path: nil
    )
}

/// Today holds `t1` and `t2` open and `t3` done; the project list holds `t1`.
func outboxSnapshot(vaultId: String = "vault-1", titles: Bool = true) -> TasksSnapshot {
    let today = TasksSnapshot.List(
        rows: ["t1", "t2"], overdue: 0, openCount: 2, done: ["t3"], doneCount: 1, total: 3
    )
    let project = TasksSnapshot.List(rows: ["t1"], overdue: 0, openCount: 1, done: [], doneCount: 0, total: 1)
    return TasksSnapshot(
        vaultId: vaultId,
        writtenAt: Date(timeIntervalSince1970: 1_799_990_000),
        days: [TasksSnapshot.Day(date: "2027-01-15", lists: ["today": today])],
        lists: ["project:p": project],
        tasks: [
            "t1": outboxRow(titles ? "Secret call" : nil),
            "t2": outboxRow(titles ? "Secret draft" : nil),
            "t3": outboxRow(titles ? "Secret done" : nil, done: true)
        ]
    )
}

/// A tap as `ToggleTaskIntent.perform()` records it.
private func tap(_ taskId: String, _ vaultId: String = "vault-1", done: Bool) -> WidgetAction {
    WidgetAction(
        vaultId: vaultId, createdAt: tappedAt, kind: done ? .completeTask : .reopenTask, taskId: taskId,
        localNow: "2027-01-15T08:00:00"
    )
}

@MainActor
@Suite("Widget outbox")
struct WidgetOutboxTests {
    /// Every later build reads what this build wrote: these key names, the
    /// kind's raw values and the date format are the contract.
    @Test("an outbox action keeps its key names, and old and newer files still read")
    func golden() throws {
        let group = try TemporaryGroup()
        let action = WidgetAction(
            id: "A1", vaultId: "vault-1", createdAt: tappedAt, kind: .completeTask, taskId: "t1",
            localNow: "2027-01-15T08:00:00"
        )
        let golden = ##"{"createdAt":"2027-01-15T08:00:00.250Z","id":"A1","kind":"completeTask","##
            + ##""localNow":"2027-01-15T08:00:00","schema":1,"taskId":"t1","vaultId":"vault-1"}"##

        try WidgetOutbox(group.store).append(action)

        let written = try Data(contentsOf: group.folder.appendingPathComponent("outbox/A1.json"))
        #expect(String(bytes: written, encoding: .utf8) == golden)
        #expect(WidgetOutbox.decode(Data(golden.utf8)) == action)
        let reopen = golden.replacingOccurrences(of: "completeTask", with: "reopenTask")
        #expect(WidgetOutbox.decode(Data(reopen.utf8))?.kind == .reopenTask)
        // A date without milliseconds, and a field a newer build added.
        let older = golden.replacingOccurrences(of: ".250Z", with: "Z")
            .replacingOccurrences(of: #""id":"A1","#, with: #""id":"A1","later":true,"#)
        #expect(WidgetOutbox.decode(Data(older.utf8))?.createdAt == Date(timeIntervalSince1970: 1_800_000_000))
        #expect(WidgetOutbox.decode(Data(older.utf8))?.order == nil)

        var ordered = action
        ordered.id = "A2"
        ordered.order = WidgetAction.Order(boot: "B-1", tick: 42)
        try WidgetOutbox(group.store).append(ordered)
        let withOrder = golden.replacingOccurrences(of: #""id":"A1","#, with: #""id":"A2","#)
            .replacingOccurrences(
                of: #""localNow":"2027-01-15T08:00:00","#,
                with: ##""localNow":"2027-01-15T08:00:00","order":{"boot":"B-1","tick":42},"##
            )
        let writtenOrder = try Data(contentsOf: group.folder.appendingPathComponent("outbox/A2.json"))
        #expect(String(bytes: writtenOrder, encoding: .utf8) == withOrder)
        #expect(WidgetOutbox.decode(Data(withOrder.utf8)) == ordered)
    }

    @Test("within one boot taps keep their tick order when the wall clock steps back; across boots createdAt orders")
    func monotonicOrder() throws {
        func tapped(_ id: String, at seconds: TimeInterval, _ order: WidgetAction.Order?) -> WidgetAction {
            WidgetAction(
                id: id, vaultId: "vault-1", createdAt: tappedAt.addingTimeInterval(seconds), kind: .completeTask,
                taskId: "t1", localNow: "2027-01-15T08:00:00", order: order
            )
        }
        // Boot A: the clock stepped back 60 s between the first and second tap.
        let first = tapped("a1", at: 0, .init(boot: "A", tick: 100))
        let second = tapped("a2", at: -60, .init(boot: "A", tick: 200))
        // Boot B, a day later, and a file from before the field.
        let rebooted = tapped("b1", at: 86400, .init(boot: "B", tick: 5))
        let legacy = tapped("c1", at: 30, nil)

        let ordered = WidgetOutbox.ordered([rebooted, legacy, second, first])

        // By createdAt: a2, a1, c1, b1. Boot A's two places take tick order.
        #expect(ordered.map(\.id) == ["a1", "a2", "c1", "b1"])

        let now = try #require(WidgetAction.Order.current())
        let later = try #require(WidgetAction.Order.current())
        #expect(now.boot == later.boot)
        #expect(now.tick <= later.tick)
    }

    @Test("a file this build cannot decode goes once it is seven days old, and not before")
    func undecodableExpires() throws {
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(tap("t1", done: true))
        let folder = group.folder.appendingPathComponent(WidgetOutbox.folderName)
        let fresh = folder.appendingPathComponent("fresh.json")
        let old = folder.appendingPathComponent("old.json")
        try Data("{not json".utf8).write(to: fresh)
        try Data(#"{"schema":2}"#.utf8).write(to: old)
        let now = Date()
        try FileManager.default.setAttributes(
            [.modificationDate: now.addingTimeInterval(-8 * 24 * 3600)], ofItemAtPath: old.path
        )

        #expect(outbox.pending(now: now).map(\.taskId) == ["t1"])

        #expect(FileManager.default.fileExists(atPath: fresh.path))
        #expect(!FileManager.default.fileExists(atPath: old.path))
    }

    @Test("pending lists actions oldest first, leaves unreadable files alone, and remove deletes one")
    func pendingOrder() throws {
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        let kinds: [WidgetAction.Kind] = [.completeTask, .reopenTask, .completeTask]
        // Taps 100 ms apart, written out of order, with ids against the order.
        for (index, kind) in kinds.enumerated().reversed() {
            try outbox.append(WidgetAction(
                id: "\(9 - index)", vaultId: "vault-1", createdAt: tappedAt.addingTimeInterval(Double(index) / 10),
                kind: kind, taskId: "t1", localNow: "2027-01-15T08:00:00"
            ))
        }
        let newer = ##"{"createdAt":"2027-01-15T08:00:00.000Z","id":"N","kind":"archiveTask","##
            + ##""localNow":"2027-01-15T08:00:00","schema":1,"taskId":"t1","vaultId":"vault-1"}"##
        let newerURL = group.folder.appendingPathComponent("outbox/N.json")
        try Data(newer.utf8).write(to: newerURL)
        try Data(newer.replacingOccurrences(of: #""schema":1"#, with: #""schema":2"#).utf8)
            .write(to: group.folder.appendingPathComponent("outbox/S.json"))

        #expect(outbox.pending().map(\.id) == ["9", "8", "7"])
        #expect(outbox.pending().map(\.kind) == kinds)

        try outbox.remove("8")
        #expect(outbox.pending().map(\.id) == ["9", "7"])
        #expect(FileManager.default.fileExists(atPath: newerURL.path))
    }

    @Test("a sign-out or vault switch clear removes the outbox with the snapshot")
    func clearRemovesOutbox() throws {
        let group = try TemporaryGroup()
        let outbox = WidgetOutbox(group.store)
        try outbox.append(WidgetAction(
            vaultId: "vault-1", createdAt: tappedAt, kind: .completeTask, taskId: "t1", localNow: "2027-01-15T08:00:00"
        ))

        try group.store.clear()

        #expect(outbox.pending().isEmpty)
    }

    @Test("a tap appends the action, then draws it, then calls the host")
    func tapRecordsThenDraws() async throws {
        let group = try TemporaryGroup()
        try group.store.write(outboxSnapshot())
        var hostSaw: [WidgetAction] = []

        let recorded = await ToggleTaskIntent.toggle(
            tap("t1", "vault-1", done: true), files: group.store,
            host: { hostSaw = WidgetOutbox(group.store).pending() }
        )

        #expect(recorded)
        // A reader that starts after a kill finds the whole action.
        let pending = WidgetOutbox(TemporaryGroup.reopen(group)).pending()
        #expect(pending.count == 1)
        #expect(pending.first?.kind == .completeTask)
        #expect(pending.first?.taskId == "t1")
        #expect(pending.first?.vaultId == "vault-1")
        #expect(pending.first?.localNow == "2027-01-15T08:00:00")
        #expect(hostSaw == pending)
        let drawn = try #require(group.store.read(TasksSnapshot.self).value)
        #expect(drawn == outboxSnapshot().toggling("t1", done: true))
        #expect(drawn.writtenAt == outboxSnapshot().writtenAt)
    }

    @Test("a tap whose action cannot be written draws nothing")
    func failedAppendDrawsNothing() async throws {
        let group = try TemporaryGroup()
        try group.store.write(outboxSnapshot())
        // A file where the outbox folder goes: the append fails.
        try Data().write(to: group.folder.appendingPathComponent(WidgetOutbox.folderName))
        var hostCalled = false

        let recorded = await ToggleTaskIntent.toggle(
            tap("t1", "vault-1", done: true), files: group.store,
            host: { hostCalled = true }
        )

        #expect(!recorded)
        #expect(!hostCalled)
        #expect(group.store.read(TasksSnapshot.self).value == outboxSnapshot())
    }

    @Test("a tap for another vault's task records the action and leaves this vault's file alone")
    func otherVaultFileUntouched() async throws {
        let group = try TemporaryGroup()
        try group.store.write(outboxSnapshot(vaultId: "vault-2"))

        await ToggleTaskIntent.toggle(
            tap("t1", "vault-1", done: true), files: group.store, host: nil
        )

        #expect(group.store.read(TasksSnapshot.self).value == outboxSnapshot(vaultId: "vault-2"))
        #expect(WidgetOutbox(group.store).pending().map(\.vaultId) == ["vault-1"])
    }

    @Test("with content off a tap writes no title into the app group")
    func contentOffWritesNoTitle() async throws {
        let group = try TemporaryGroup()
        try group.store.write(outboxSnapshot(titles: false))

        await ToggleTaskIntent.toggle(
            tap("t1", "vault-1", done: true), files: group.store, host: nil
        )
        await ToggleTaskIntent.toggle(
            tap("t3", "vault-1", done: false), files: group.store, host: nil
        )

        let bytes = try #require(String(bytes: group.allBytes(), encoding: .utf8))
        #expect(!bytes.contains("Secret"))
        #expect(WidgetOutbox(group.store).pending().count == 2)
    }
}

extension TemporaryGroup {
    /// A second store over the same folder, as a process started later sees it.
    static func reopen(_ group: TemporaryGroup) -> WidgetSnapshotStore {
        WidgetSnapshotStore(root: group.root)
    }
}
