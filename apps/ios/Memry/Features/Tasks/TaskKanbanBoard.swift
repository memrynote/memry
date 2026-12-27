import MemryCore
import SwiftUI

// TP049, redesigned (RD16, Paper "Board (paged columns)"). The kanban board
// (desktop `components/tasks/kanban/kanban-board.tsx`).
//
// **Paged columns.** One column at a time, paging horizontally
// (`viewAligned`), the next one peeking in at the trailing edge; page dots
// below say where you are and page on tap. At regular width a column stops
// at `maxColumnWidth`, so a wide pane shows several at once (#4350); compact
// width keeps one column per page. Each non-empty column scrolls vertically
// inside the board's viewport with a `LazyVStack`, and the board header
// collapses into the navigation title when the active column scrolls or in
// constrained vertical height (landscape, inline quick-add). The column mode
// is the "…" menu's "Columns" (RD12).
//
// **Moving a card.** Drag it onto the column peeking at the edge; any column,
// near or far, is in the card's long-press "Move to" menu and in its VoiceOver
// actions (a drag across a paged scroll view does not page it).

struct TaskKanbanBoard<Header: View>: View {
    let store: TasksStore
    @Binding var titleCollapsed: Bool
    @ViewBuilder let header: () -> Header

    @State private var dueBuckets: [String: String] = [:]
    @State private var visibleColumn: String?
    @State private var scrolledColumns: Set<String> = []
    @State private var addingColumns: Set<String> = []
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    /// How much of the next column shows at the trailing edge.
    private static var peek: CGFloat { Tokens.Size.minimumHitArea + Tokens.Space.section }
    /// A column's widest at regular width: about desktop's column.
    private static var maxColumnWidth: CGFloat { 340 }

    private var columnCap: CGFloat {
        LayoutWidth(horizontal: horizontalSizeClass, vertical: verticalSizeClass) == .regular ? Self.maxColumnWidth : .infinity
    }

    private var isCompactHeight: Bool { verticalSizeClass == .compact }
    private var isInlineAdding: Bool { !addingColumns.isEmpty }

    private func showsHeader(for lanes: [KanbanLane]) -> Bool {
        guard !isCompactHeight, !isInlineAdding else { return false }
        let activeId = visibleColumn ?? lanes.first?.id
        return activeId.map { !scrolledColumns.contains($0) } ?? true
    }

    private var showsPageDots: Bool {
        !isCompactHeight && !isInlineAdding
    }

    private var verticalSpacing: CGFloat {
        (isCompactHeight || dynamicTypeSize.isAccessibilitySize) ? Tokens.Space.small : Tokens.Space.medium
    }

    private var bottomPadding: CGFloat {
        if isInlineAdding { return 0 }
        if isCompactHeight { return Tokens.Space.small }
        if dynamicTypeSize.isAccessibilitySize { return Tokens.Space.medium }
        return Tokens.Space.screenBlock
    }

    var body: some View {
        let lanes = store.kanbanLanes(dueBuckets: dueBuckets)
        let allColumns = lanes.map(\.column)
        let headerVisible = showsHeader(for: lanes)
        VStack(alignment: .leading, spacing: verticalSpacing) {
            if headerVisible {
                header()
                    .padding(.horizontal, TaskLayout.edge)
                    .pullToQuickOpenOnSurface()
            }
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: Tokens.Space.medium) {
                    ForEach(lanes) { lane in
                        KanbanColumnView(
                            store: store,
                            lane: lane,
                            allColumns: allColumns,
                            onDrop: drop,
                            onScrollCollapsedChange: { collapsed in
                                if collapsed {
                                    scrolledColumns.insert(lane.id)
                                } else {
                                    scrolledColumns.remove(lane.id)
                                }
                            },
                            onAddingChange: { adding in
                                if adding {
                                    addingColumns.insert(lane.id)
                                } else {
                                    addingColumns.remove(lane.id)
                                }
                            }
                        )
                        .containerRelativeFrame(.horizontal) { length, _ in
                            min(max(length - Self.peek - Tokens.Space.medium, Tokens.Size.minimumHitArea), columnCap)
                        }
                        .id(lane.id)
                    }
                }
                .scrollTargetLayout()
            }
            .frame(maxHeight: .infinity, alignment: .top)
            .scrollTargetBehavior(.viewAligned)
            .scrollPosition(id: $visibleColumn, anchor: .leading)
            .contentMargins(.horizontal, Tokens.Space.inset, for: .scrollContent)
            .scrollIndicators(.hidden)
            if showsPageDots {
                KanbanPageDots(lanes: lanes, visibleColumn: $visibleColumn)
            }
        }
        .padding(.bottom, bottomPadding)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Tokens.Canvas.background.color)
        .onAppear { titleCollapsed = !headerVisible }
        .onChange(of: headerVisible) { _, visible in titleCollapsed = !visible }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(TasksCopy.kanbanBoard)
        .accessibilityIdentifier("tasks.kanban.board")
        .task(id: BucketKey(result: store.result, mode: store.kanbanEffectiveMode)) {
            dueBuckets = store.kanbanEffectiveMode == .dueDate ? await store.kanbanLoadDueBuckets() : [:]
        }
        // A new column set starts at its first column (dots and scroll agree).
        .onChange(of: store.kanbanEffectiveMode) { _, _ in
            scrolledColumns = []
            addingColumns = []
            visibleColumn = store.kanbanLanes(dueBuckets: dueBuckets).first?.id
        }
    }

    /// A task id dropped on a column.
    private func drop(_ taskId: String, on column: KanbanColumn) {
        let buckets = dueBuckets
        Task { await store.kanbanMove(taskId: taskId, to: column, dueBuckets: buckets) }
    }

    /// Reloads the due buckets whenever the page answer or the mode changes.
    private struct BucketKey: Equatable {
        let result: TaskViewResult?
        let mode: KanbanColumnMode
    }
}

/// One dot per column, the visible one in ink; a tap pages to it. VoiceOver
/// reads it as one adjustable "Column 2 of 3, In Progress".
private struct KanbanPageDots: View {
    let lanes: [KanbanLane]
    @Binding var visibleColumn: String?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var current: Int {
        lanes.firstIndex { $0.id == visibleColumn } ?? 0
    }

    var body: some View {
        if lanes.count > 1 {
            HStack(spacing: Tokens.Space.small) {
                ForEach(Array(lanes.enumerated()), id: \.element.id) { index, lane in
                    Circle()
                        .fill(index == current ? Tokens.Text.primary.color : Tokens.Line.border.color)
                        .frame(width: Tokens.Space.small, height: Tokens.Space.small)
                        .frame(minWidth: Tokens.Space.section, minHeight: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                        .onTapGesture { page(to: lane.id) }
                }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(TasksCopy.kanbanPage(current + 1, of: lanes.count, title: lanes[current].column.title))
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: if current + 1 < lanes.count { page(to: lanes[current + 1].id) }
                case .decrement: if current > 0 { page(to: lanes[current - 1].id) }
                @unknown default: break
                }
            }
            .accessibilityIdentifier("tasks.kanban.pageDots")
        }
    }

    private func page(to id: String) {
        withAnimation(Tokens.animation(.normal, .moving, reduceMotion: reduceMotion)) {
            visibleColumn = id
        }
    }
}

extension TasksCopy {
    static func kanbanPage(_ index: Int, of total: Int, title: String) -> String {
        String(localized: "Column \(index) of \(total), \(title)")
    }
}
