import MemryCore
import SwiftUI

// IB10 / IB11 / IB12 / IB19. The pushed detail (Paper 10-12): the kind and
// capture time, the title (editable for voice, image and PDF, desktop's
// rule), the per-type body, and a bottom glass bar with Archive, Convert
// (hidden for note-only types) and the primary "File…" (no suggestion to
// name, D5). An archived capture is read-only with Restore and Delete
// permanently (Paper 19). Opening a reminder capture marks it viewed.
// Beside the list (#4349) the detail stays put after an action: the list
// hands the selection to the next item, and the router moves off an item no
// list holds.

struct InboxDetailView: View {
    let itemId: String
    let store: InboxStore
    /// The detail column beside the list, not a page pushed over it.
    var inColumn = false
    /// False for an item the app selected rather than the user opened.
    var marksViewed = true

    @Environment(\.dismiss) private var dismiss
    @Environment(InboxRouter.self) private var router
    @Environment(\.vaultSyncPasses) private var syncPasses
    @State private var item: InboxItemRecord?
    @State private var loaded = false
    @State private var title = ""
    @State private var sheets = InboxSheets()
    @State private var confirmingDelete = false
    @FocusState private var titleFocused: Bool

    private var isArchived: Bool { item?.archivedAtMs != nil }
    private var isFiled: Bool { item?.filedAtMs != nil }
    private var editableTitle: Bool { ["voice", "image", "pdf"].contains(item?.itemType ?? "") && !isArchived }

    var body: some View {
        Group {
            if let item {
                ScrollView {
                    VStack(alignment: .leading, spacing: Tokens.Space.inset) {
                        header(item)
                        InboxDetailContent(item: item, store: store, editable: !isArchived && !isFiled)
                            .task(id: item.id) { await store.downloadFile(of: item) }
                            // Opened offline, it downloads once a pass runs.
                            .onChange(of: syncPasses) {
                                Task { await store.downloadFile(of: item, afterPass: true) }
                            }
                    }
                    .measuredColumn(Tokens.Size.reading)
                    .padding(.horizontal, InboxLayout.edge)
                    .padding(.bottom, Tokens.Space.screenBlock * 3)
                }
                .pullToQuickOpen()
                .scrollDismissesKeyboard(.interactively)
                .safeAreaInset(edge: .bottom) { bottomBar(item) }
            } else if loaded {
                ContentUnavailableView(InboxCopy.itemGone, systemImage: "tray", description: Text(InboxCopy.itemGoneDetail))
                    .accessibilityIdentifier("inbox.detail.missing")
            } else {
                ProgressView()
            }
        }
        .background(Tokens.Canvas.background.color)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let item, !isArchived, !isFiled { ToolbarItem(placement: .topBarTrailing) { menu(item) } } }
        .toolbar(inColumn ? .automatic : .hidden, for: .tabBar)
        .inboxSheets($sheets, store: store) { leave() }
        .confirmationDialog(InboxCopy.deleteTitle, isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button(InboxCopy.deletePermanently, role: .destructive) {
                guard let item else { return }
                Task {
                    await store.deletePermanently(item)
                    leave()
                }
            }
        } message: {
            Text(InboxCopy.deleteBody)
        }
        // An open of the item the app selected marks it viewed: same item,
        // new key.
        .task(id: "\(itemId)|\(marksViewed)") { await load() }
        .onDisappear(perform: saveTitle)
        .onChange(of: store.items) { _, _ in Task { await reload() } }
    }

    private func header(_ item: InboxItemRecord) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            HStack(spacing: Tokens.Space.tight + 2) {
                Image(systemName: InboxTypeGlyph.symbol(item.itemType))
                    .foregroundStyle(Tokens.Inbox.type(item.itemType).color)
                    .accessibilityHidden(true)
                Text(InboxCopy.detailKind(InboxCopy.kindName(item.itemType), InboxDetailFormat.captured(item.createdAtMs, now: store.clock())))
                    .foregroundStyle(Tokens.Text.tertiary.color)
            }
            .font(Tokens.Typography.caption.font)
            if editableTitle {
                TextField(item.itemType == "voice" ? InboxCopy.voiceTitlePlaceholder : InboxCopy.titlePlaceholder,
                          text: $title, axis: .vertical)
                    .font(TypeRole(.documentTitle, weight: .bold).font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .focused($titleFocused)
                    .submitLabel(.done)
                    .onSubmit(saveTitle)
                    .onChange(of: titleFocused) { _, focused in if !focused { saveTitle() } }
                    // A vertical field turns Done into a newline; treat it as submit.
                    .onChange(of: title) { _, new in
                        guard new.contains("\n") else { return }
                        title = new.replacingOccurrences(of: "\n", with: "")
                        titleFocused = false
                    }
                    .accessibilityIdentifier("inbox.detail.title")
            } else {
                Text(InboxMeta.displayTitle(item))
                    .font(TypeRole(.documentTitle, weight: .bold).font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("inbox.detail.title")
            }
        }
        .padding(.top, Tokens.Space.small)
    }

    @ViewBuilder
    private func bottomBar(_ item: InboxItemRecord) -> some View {
        if isFiled {
            EmptyView()
        } else if isArchived {
            HStack(spacing: Tokens.Space.small) {
                barButton(InboxCopy.deletePermanently, "trash", role: .destructive) { confirmingDelete = true }
                    .accessibilityIdentifier("inbox.detail.delete")
                primaryButton(InboxCopy.restore, "arrow.uturn.backward") {
                    Task {
                        await store.restore(item)
                        leave()
                    }
                }
                .accessibilityIdentifier("inbox.detail.restore")
            }
            .padding(Tokens.Space.tight)
            .chromeGlass(in: .capsule)
            .measuredColumn(Tokens.Size.reading)
            .padding(.horizontal, InboxLayout.edge)
            .dynamicTypeSize(...InboxLayout.barTypeCap)
        } else {
            HStack(spacing: Tokens.Space.small) {
                barButton(InboxCopy.archive, "archivebox") {
                    Task {
                        await store.archive(item)
                        leave()
                    }
                }
                .accessibilityIdentifier("inbox.detail.archive")
                if !item.isNoteOnly {
                    barButton(InboxCopy.convert, "arrow.left.arrow.right") { sheets.convert = InboxConvertRequest(item: item) }
                        .accessibilityIdentifier("inbox.detail.convert")
                }
                fileButton { sheets.file = InboxFileRequest(ids: [item.id]) }
                    .accessibilityIdentifier("inbox.detail.file")
            }
            .padding(Tokens.Space.tight)
            .chromeGlass(in: .capsule)
            .measuredColumn(Tokens.Size.reading)
            .padding(.horizontal, InboxLayout.edge)
            .dynamicTypeSize(...InboxLayout.barTypeCap)
        }
    }

    private func barButton(_ label: String, _ symbol: String, role: ButtonRole? = nil, action: @escaping () -> Void) -> some View {
        Button(role: role, action: action) {
            VStack(spacing: 2) {
                Image(systemName: symbol).font(Tokens.Typography.body.font)
                Text(label).font(Tokens.Typography.caption.font)
            }
            .foregroundStyle(role == .destructive ? Tokens.Interaction.destructive.color : Tokens.Text.primary.color)
            .frame(minWidth: Tokens.Size.minimumHitArea + Tokens.Space.inset, minHeight: Tokens.Size.minimumHitArea)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityShowsLargeContentViewer { Label(label, systemImage: symbol) }
    }

    private func primaryButton(_ label: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(label, systemImage: symbol)
                .font(Tokens.Typography.body.font.weight(.semibold))
                .foregroundStyle(Tokens.Tint.foreground.color)
                .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea + Tokens.Space.tight)
        }
        .buttonStyle(.glassProminent)
        .tint(Tokens.Tint.base.color)
        .accessibilityShowsLargeContentViewer { Label(label, systemImage: symbol) }
    }

    /// File stays in the default glass, not the tinted prominent style: it opens a picker, it does not commit.
    private func fileButton(action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(InboxCopy.fileEllipsis, systemImage: "folder")
                .font(Tokens.Typography.body.font.weight(.semibold))
                .foregroundStyle(Tokens.Text.primary.color)
                .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea + Tokens.Space.tight)
        }
        .buttonStyle(.glass)
        .accessibilityShowsLargeContentViewer { Label(InboxCopy.fileEllipsis, systemImage: "folder") }
    }

    private func menu(_ item: InboxItemRecord) -> some View {
        Menu {
            Menu {
                InboxSnoozeMenuItems(now: store.clock()) { date in
                    Task {
                        await store.snooze([item.id], until: date)
                        leave()
                    }
                } pickDate: {
                    sheets.snooze = InboxIdList(ids: [item.id])
                }
            } label: {
                Label(InboxCopy.snooze, systemImage: "moon.zzz")
            }
            if let link = item.sourceUrl, let url = URL(string: link) {
                Link(destination: url) { Label(InboxCopy.openLink, systemImage: "safari") }
            }
            if item.itemType != "note", item.itemType != "reminder", !editableTitle {
                Button(InboxCopy.rename, systemImage: "pencil") { sheets.rename = item }
            }
        } label: {
            Image(systemName: "ellipsis").accessibilityLabel(InboxCopy.more)
        }
        .accessibilityIdentifier("inbox.detail.more")
    }

    private func load() async {
        await reload()
        loaded = true
        if marksViewed, let item, item.itemType == "reminder", item.viewedAtMs == nil { await store.markViewed(item.id) }
    }

    private func reload() async {
        let fresh = await store.fetch(itemId)
        item = fresh
        if !titleFocused { title = fresh?.title ?? "" }
    }

    private func leave() {
        if inColumn { router.left(itemId, order: store.detailOrder) } else { dismiss() }
    }

    private func saveTitle() {
        guard let item, title != item.title else { return }
        Task { await store.rename(item.id, to: title) }
    }
}

enum InboxDetailFormat {
    /// `content.capturedAt` with `todayAt` / `yesterdayAt` / `dateAt`.
    static func captured(_ ms: Int64, now: Date, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
        let time = date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
        if calendar.isDate(date, inSameDayAs: now) {
            return String(localized: "today at \(time)", comment: "Capture time, mid-sentence")
        }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return String(localized: "yesterday at \(time)", comment: "Capture time, mid-sentence")
        }
        let day = date.formatted(.dateTime.month(.abbreviated).day())
        return String(localized: "\(day) at \(time)", comment: "Capture time, mid-sentence")
    }
}
