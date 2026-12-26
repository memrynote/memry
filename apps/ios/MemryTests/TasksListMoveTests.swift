import Foundation
@testable import Memry
import Testing

/// TP050: one `onMove` over the flattened list decides between a reorder
/// inside a group and a reschedule into another due-date group.
@Suite("Task list moves")
struct TasksListMoveTests {
    private func section(_ id: String, rows: [String], bucket: Bool, titled: Bool = true) -> TaskListSection {
        TaskListSection(
            id: id,
            kind: .group,
            title: titled ? id : nil,
            color: nil,
            count: rows.count,
            isCollapsed: false,
            dropBucket: bucket ? TaskDueBucket(groupKey: id, sortField: "dueDate") : nil,
            rows: rows.map { TaskListRow(id: $0, depth: $0.hasPrefix("sub") ? 1 : 0) }
        )
    }

    /// today: [h, a, b, sub1] tomorrow: [h, c] done: [h, d]
    private var sections: [TaskListSection] {
        [
            section("today", rows: ["a", "b", "sub1"], bucket: true),
            section("tomorrow", rows: ["c"], bucket: true),
            section("done", rows: ["d"], bucket: false)
        ]
    }

    @Test func headers_are_rows_before_their_section() {
        let items = TaskListFlatItem.items(sections)
        #expect(items.map(\.id) == [
            "header:today", "row:a", "row:b", "row:sub1",
            "header:tomorrow", "row:c",
            "header:done", "row:d"
        ])
        let flat = TaskListFlatItem.items([section("flat", rows: ["x"], bucket: false, titled: false)])
        #expect(flat.map(\.id) == ["row:x"])
    }

    @Test func a_move_inside_a_group_is_a_section_relative_reorder() {
        let items = TaskListFlatItem.items(sections)
        // b (flat 2) above a (flat 1): destination 1 -> section index 0.
        #expect(TaskListMove.resolve(items, sections: sections, from: [2], to: 1)
            == .reorder(section: 0, from: [1], to: 0))
        // a to the end of today, just above tomorrow's header.
        #expect(TaskListMove.resolve(items, sections: sections, from: [1], to: 4)
            == .reorder(section: 0, from: [0], to: 3))
    }

    @Test func a_move_into_another_date_group_reschedules_there() {
        let items = TaskListFlatItem.items(sections)
        // a under tomorrow's header, and a below c.
        let intoTomorrow = TaskListMove.reschedule(section: 1, ids: ["a"])
        #expect(TaskListMove.resolve(items, sections: sections, from: [1], to: 5) == intoTomorrow)
        #expect(TaskListMove.resolve(items, sections: sections, from: [1], to: 6) == intoTomorrow)
    }

    @Test func done_headers_top_and_subtasks_take_nothing() {
        let items = TaskListFlatItem.items(sections)
        #expect(TaskListMove.resolve(items, sections: sections, from: [1], to: 8) == .none)
        #expect(TaskListMove.resolve(items, sections: sections, from: [0], to: 5) == .none)
        #expect(TaskListMove.resolve(items, sections: sections, from: [5], to: 0) == .none)
        #expect(TaskListMove.resolve(items, sections: sections, from: [3], to: 6) == .none)
    }

    /// Differential check: precomputed `TaskListSection.moveTargets` and
    /// `TaskListFlatItem.moveTargets` match the reference O(N) top-level scan
    /// for empty, collapsed, single-row, nested depth-1/2, and random sections.
    @Test func precomputed_move_targets_match_reference_scan_and_reorder_semantics() {
        func referenceTargets(in section: TaskListSection, row: TaskListRow) -> TaskRowMoveTargets? {
            let tops = section.rows.enumerated().filter { $0.element.depth == 0 }.map(\.offset)
            guard row.depth == 0, let place = tops.firstIndex(where: { section.rows[$0].id == row.id }) else {
                return nil
            }
            let index = tops[place]
            let up = place > 0 ? tops[place - 1] : nil
            let down: Int? = if place + 1 < tops.count {
                place + 2 < tops.count ? tops[place + 2] : section.rows.count
            } else {
                nil
            }
            return TaskRowMoveTargets(index: index, upDestination: up, downDestination: down)
        }

        let edgeSections: [TaskListSection] = [
            // Empty section
            TaskListSection(id: "empty", kind: .flat, title: nil, color: nil, count: 0, isCollapsed: false, dropBucket: nil, rows: []),
            // Collapsed section (non-zero count, empty rows)
            TaskListSection(id: "collapsed", kind: .group, title: "Collapsed", color: nil, count: 3, isCollapsed: true, dropBucket: nil, rows: []),
            // Single top-level row
            TaskListSection(id: "single", kind: .flat, title: nil, color: nil, count: 1, isCollapsed: false, dropBucket: nil, rows: [
                TaskListRow(id: "only", depth: 0)
            ]),
            // Single top-level row with nested subtasks
            TaskListSection(id: "single-tree", kind: .group, title: "One", color: nil, count: 1, isCollapsed: false, dropBucket: nil, rows: [
                TaskListRow(id: "p0", depth: 0),
                TaskListRow(id: "p0-s1", depth: 1),
                TaskListRow(id: "p0-s2", depth: 2)
            ]),
            // Multiple top-level rows with nested depth 1 & 2 subtasks
            TaskListSection(id: "nested", kind: .group, title: "Nested", color: nil, count: 3, isCollapsed: false, dropBucket: nil, rows: [
                TaskListRow(id: "a", depth: 0),
                TaskListRow(id: "a1", depth: 1),
                TaskListRow(id: "a2", depth: 2),
                TaskListRow(id: "b", depth: 0),
                TaskListRow(id: "b1", depth: 1),
                TaskListRow(id: "c", depth: 0)
            ])
        ]

        // Explicit spot checks on `nested`: tops = [0, 3, 5], rows.count = 6
        let nested = edgeSections[4]
        #expect(nested.topRowIndices == [0, 3, 5])
        #expect(nested.moveTargets(topPlace: 0) == TaskRowMoveTargets(index: 0, upDestination: nil, downDestination: 5))
        #expect(nested.moveTargets(topPlace: 1) == TaskRowMoveTargets(index: 3, upDestination: 0, downDestination: 6))
        #expect(nested.moveTargets(topPlace: 2) == TaskRowMoveTargets(index: 5, upDestination: 3, downDestination: nil))
        #expect(nested.moveTargets(topPlace: 3) == nil)

        // Generate 30 deterministic pseudo-random sections with varying sizes & depths
        var state: UInt64 = 0x5EED_1044
        func nextRand() -> UInt64 {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return state >> 33
        }
        var allSections = edgeSections
        for s in 0..<30 {
            let count = Int(nextRand() % 40)
            var rows: [TaskListRow] = []
            var topCount = 0
            for r in 0..<count {
                let depth: Int
                if r == 0 {
                    depth = 0
                } else {
                    let roll = nextRand() % 10
                    depth = roll < 5 ? 0 : (roll < 8 ? 1 : 2)
                }
                if depth == 0 { topCount += 1 }
                rows.append(TaskListRow(id: "s\(s)-r\(r)", depth: depth))
            }
            allSections.append(TaskListSection(
                id: "rand-\(s)", kind: .group, title: s % 2 == 0 ? "R\(s)" : nil,
                color: nil, count: topCount, isCollapsed: false, dropBucket: nil, rows: rows
            ))
        }

        let flat = TaskListFlatItem.items(allSections)
        for item in flat {
            let section = allSections[item.section]
            guard let row = item.row else {
                #expect(item.moveTargets == nil)
                continue
            }
            let expected = referenceTargets(in: section, row: row)
            #expect(item.moveTargets == expected)

            // Verify applying non-nil up/down targets moves top-level order by exactly -1 / +1.
            if let targets = item.moveTargets {
                let topIds = section.rows.filter { $0.depth == 0 }.map(\.id)
                let pos = topIds.firstIndex(of: row.id)!
                if let up = targets.upDestination {
                    let moved = TaskReorder.topLevelOrder(rows: section.rows, moving: [targets.index], destination: up)
                    #expect(moved.firstIndex(of: row.id) == pos - 1)
                } else {
                    #expect(pos == 0)
                }
                if let down = targets.downDestination {
                    let moved = TaskReorder.topLevelOrder(rows: section.rows, moving: [targets.index], destination: down)
                    #expect(moved.firstIndex(of: row.id) == pos + 1)
                } else {
                    #expect(pos == topIds.count - 1)
                }
            }
        }
    }
}
