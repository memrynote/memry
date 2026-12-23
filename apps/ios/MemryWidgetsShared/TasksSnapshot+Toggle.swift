import Foundation

// #4932. What a checkbox tap draws before the app has applied it: the task
// moves between the open and the done rows of every list that holds it, and
// the counts follow. A display patch, not a task rule: the next file the app
// writes from the vault replaces it, a repeating task's next occurrence and a
// parent's subtasks included.

extension TasksSnapshot {
    /// The file with `taskId` drawn done (`done`) or open. A task the file
    /// does not hold, or one already in that state, leaves the file as it is,
    /// so a patch applied twice is applied once.
    func toggling(_ taskId: String, done: Bool) -> TasksSnapshot {
        guard var row = tasks[taskId], row.isDone != done else { return self }
        var file = self
        row.isDone = done
        file.tasks[taskId] = row
        file.lists = lists.mapValues { $0.toggling(taskId, done: done) }
        file.days = days.map { day in
            var day = day
            day.lists = day.lists.mapValues { $0.toggling(taskId, done: done) }
            return day
        }
        return file
    }
}

extension TasksSnapshot.List {
    /// The list with `id` moved to the top of the done rows (`done`) or to
    /// the first open row after the overdue ones; a list that does not hold
    /// it is returned as it is.
    func toggling(_ id: String, done: Bool) -> Self {
        var list = self
        if done, let index = rows.firstIndex(of: id) {
            list.rows.remove(at: index)
            if index < overdue { list.overdue -= 1 }
            list.headers = headers(removingRow: index)
            list.openCount = max(0, openCount - 1)
            list.done.insert(id, at: 0)
            list.doneCount += 1
        } else if !done, let index = self.done.firstIndex(of: id) {
            list.done.remove(at: index)
            list.doneCount = max(0, doneCount - 1)
            let slot = min(overdue, rows.count)
            list.rows.insert(id, at: slot)
            // The header over row `slot` (Today, after Overdue) stays over it.
            list.headers = headers.map { header in
                var header = header
                if header.row > slot { header.row += 1 }
                return header
            }
            list.openCount += 1
        }
        return list
    }

    /// The headers once open row `index` is gone: those below move up one,
    /// and the header over it goes when no row is left under it.
    private func headers(removingRow index: Int) -> [TasksSnapshot.Header] {
        let next = headers.map(\.row).filter { $0 > index }.min() ?? rows.count
        return headers.compactMap { header in
            var header = header
            if header.row == index, next == index + 1 { return nil }
            if header.row > index { header.row -= 1 }
            return header
        }
    }
}
