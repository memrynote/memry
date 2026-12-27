import MemryCore
import SwiftUI

// JP040, JP041. The pushed Day page (J01-J03, J10) and moving between days.
//
// A paging `TabView` holds the shown day and its neighbours (desktop
// `PREFETCH_DAYS` = 1: building a neighbour's page reads it, which is the
// prefetch). A swipe, ‹ ›, the "Today" capsule, the rail's calendar or the
// day keys (`JournalDayShortcuts`, `MemryCommands`) replace the shown day in place through
// `JournalRouter.showDay`, so Back still leads to the month; Esc drills up.
// Each page owns its own models keyed by its date, so an edit pending on one
// day never lands on another. At regular width the Day Panel (`DayPanelRail`)
// is the Journal rail: `JournalRootView` lays it beside the page and it follows the
// shown day (#4351, #4380).

struct JournalDayScreen: View {
    let store: JournalStore
    let date: String

    @Environment(JournalRouter.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(SideRails.self) private var rails: SideRails?
    @State private var selection: String
    @State private var pages = JournalDayPages()
    @State private var titleCollapsed = false
    @State private var fog = JournalFog.Shown()
    @State private var local = LocalSettings.shared
    @State private var leaseId = UUID()

    /// Days kept either side of the shown one (desktop `PREFETCH_DAYS`).
    static let prefetchDays = 1

    init(store: JournalStore, date: String) {
        self.store = store
        self.date = date
        _selection = State(initialValue: date)
    }

    /// The shown day and its neighbours, oldest first.
    static func window(around date: String) -> [String] {
        (-prefetchDays...prefetchDays).map { JournalDates.adding($0, to: date) }
    }

    /// The date of a `j<YYYY-MM-DD>` record id (desktop `dateFromJournalId`).
    static func journalDate(ofId id: String) -> String? {
        guard id.hasPrefix("j") else { return nil }
        let date = String(id.dropFirst())
        return JournalDates.date(date) == nil ? nil : date
    }

    private var isToday: Bool { date == store.clock.today }

    var body: some View {
        pager
        // Where the panel is closed or cannot fit, the page shows the day's
        // tasks under the entry.
        .environment(\.journalRailShown, rails?.dayPanelShown(on: .journal) ?? false)
        .environment(\.fullWidthReading, local.journalIsFullWidth)
        .safeAreaInset(edge: .top) { JournalFailureBanner(store: store) }
        .background {
            ZStack(alignment: .topLeading) {
                Tokens.Canvas.background.color
                if !reduceTransparency { JournalBarFog(fog: fog) }
            }
            .ignoresSafeArea()
        }
        .onChange(of: selection) { _, day in
            if day != date { show(day) }
        }
        .onChange(of: date) { _, day in
            selection = day
            titleCollapsed = false
            let window = Self.window(around: day)
            pages.keep(window)
            registerActiveWindow(around: day)
            Task { await pages.restoreEvicted(in: window, store: store) }
        }
        .onAppear {
            registerActiveWindow(around: date)
            let window = Self.window(around: date)
            let currentDate = date
            Task {
                await pages.restoreEvicted(in: window, store: store)
                if store.reminders[currentDate] == nil {
                    await store.loadReminders(currentDate)
                }
            }
        }
        .onDisappear {
            store.releaseActiveDays(owner: leaseId)
            store.releaseActiveReminders(owner: leaseId)
        }
        .navigationTitle(titleCollapsed ? JournalCopy.inlineTitle(date) : "")
        .navigationBarTitleDisplayMode(.inline)
        .journalTitleMenu(store: store, date: date)
        // Paper J01/J10: the day page's leading glass group is ‹ › (and
        // Today); Month and Year are one tap away in the title menu, and
        // Esc drills up (desktop keys), so the system Back is not drawn.
        .navigationBarBackButtonHidden(true)
        .toolbar { toolbar }
        .background {
            JournalDayShortcuts(step: step, drillUp: { router.drillUp() })
        }
        .focusedSceneValue(\.journalDayCommands, JournalDayCommands(step: step, today: { show(store.clock.today) }))
        .accessibilityAction(named: JournalCopy.previousDay) { step(-1) }
        .accessibilityAction(named: JournalCopy.nextDay) { step(1) }
        .accessibilityAction(named: JournalCopy.goToToday) { show(store.clock.today) }
        .accessibilityIdentifier("journal.day")
        .handoff(.journalDay(date))
    }

    /// The shown day and its neighbours, paged by a swipe on touch.
    private var pager: some View {
        TabView(selection: $selection) {
            ForEach(Self.window(around: date), id: \.self) { day in
                JournalDayPage(
                    store: store,
                    date: day,
                    model: pages.model(for: day),
                    isShown: day == selection,
                    open: open,
                    titleCollapsed: $titleCollapsed,
                    fog: fog
                )
                .tag(day)
                .task { await pages.build(day, store: store) }
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarLeading) {
            Button(JournalCopy.previousDay, systemImage: "chevron.backward") { step(-1) }
                .accessibilityIdentifier("journal.day.previous")
            Button(JournalCopy.nextDay, systemImage: "chevron.forward") { step(1) }
                .accessibilityIdentifier("journal.day.next")
        }
        if !isToday {
            ToolbarSpacer(.fixed, placement: .topBarLeading)
            ToolbarItem(placement: .topBarLeading) {
                Button(JournalCopy.today) { show(store.clock.today) }
                    .accessibilityLabel(JournalCopy.goToToday)
                    .accessibilityIdentifier("journal.day.today")
            }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            JournalBellButton(store: store, date: date)
            JournalMoreMenu(
                store: store,
                date: date,
                exportText: pages.model(for: date)?.read.exportText ?? "",
                find: { pages.model(for: date)?.finding = true },
                backlinks: pages.model(for: date)?.backlinks,
                open: open,
                scanText: CameraTextCapture.isAvailable && pages.model(for: date)?.scansText == true
                    ? { Task { await pages.model(for: date)?.scanText() } } : nil
            )
        }
        DayPanelToolbarItem()
        GlobalSearchToolbarItem()
    }

    /// ‹ ›: page to the neighbour, which then becomes the shown day. Counts
    /// from `selection`, which is current even in a stale copy of this view:
    /// the hidden key buttons can keep an action built for an earlier day.
    private func step(_ days: Int) {
        let target = JournalDates.adding(days, to: selection)
        withAnimation(Tokens.animation(.normal, .moving, reduceMotion: reduceMotion)) {
            selection = target
        }
    }

    /// Replaces the shown day in place. No push animation: the page already
    /// moved (or, for Today, jumps).
    private func show(_ day: String) {
        // `selection` too: in a stale copy `date` can already equal `day`.
        guard day != date || day != selection else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { router.showDay(day) }
    }

    private func registerActiveWindow(around day: String) {
        store.setActiveDays(Set(Self.window(around: day)), owner: leaseId)
        store.setActiveReminders([day], owner: leaseId)
    }

    /// A backlink or wiki link: a journal id shows that day, a note pushes.
    private func open(_ route: NoteRoute) {
        if let day = Self.journalDate(ofId: route.id) {
            show(day)
        } else {
            router.path.append(.note(route.id))
        }
    }
}

/// The shown day's fog, drawn again behind the toolbar where the pager clips
/// the page's own copy. Same frame, so the two meet seamlessly.
///
/// Its own view, reading `JournalFog.Shown`, so a move of the page's header
/// redraws this fog alone. Held as `JournalDayScreen` state, the placement
/// re-ran that body and its toolbar on every geometry change; the toolbar's
/// layout moved the header again, and with the Journal tab behind another
/// one the passes never settled (#6670).
private struct JournalBarFog: View {
    let fog: JournalFog.Shown

    var body: some View {
        if let placement = fog.placement {
            GeometryReader { proxy in
                let origin = proxy.frame(in: .global).origin
                JournalFog(hour: placement.hour)
                    .frame(width: placement.frame.width, height: placement.frame.height)
                    .offset(x: placement.frame.minX - origin.x, y: placement.frame.minY - origin.y)
            }
        }
    }
}
