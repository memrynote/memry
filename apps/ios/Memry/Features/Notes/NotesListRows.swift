import Foundation
import MemryCore
import SwiftUI

// The browse list's rows and search results, split from `NotesListView.swift`.

/// What a search shows.
///
/// **Three different answers, and they are not interchangeable.** The index
/// answering "nothing matched" is a fact about the query. The index failing is
/// a failure, and it falls back to matching titles in the outline already on
/// screen rather than showing an error over a vault the user can still read.
/// And a vault with no index at all — the file would not open — gets the same
/// title matching, silently, because that is what it had before search
/// existed.
struct SearchResultsSection: View {
    let query: String
    let search: VaultSearchViewModel?
    let outline: VaultOutline
    let sort: BrowseSort
    let model: VaultBrowseViewModel
    let toggle: (String) -> Void

    var body: some View {
        switch search?.phase {
        case let .results(hits) where !hits.isEmpty || !(search?.taskHits.isEmpty ?? true):
            ForEach(hits, id: \.id) { hit in
                SearchHitRow(hit: hit)
            }
            // TP056: the tasks the query matched, in their own section and
            // their own ranking, each opening in the Tasks tab.
            TaskSearchResults(hits: search?.taskHits ?? [])
        case .results:
            // Nothing matched. Not an empty vault, and said as its own thing.
            ContentUnavailableView.search(text: query)
                .listRowSeparator(.hidden)
        case .searching, .idle, .none:
            // Still running, or no index: the titles this screen already holds
            // are shown rather than a blank list. They are a subset of what
            // the index will answer, never a contradiction of it.
            TitleMatches(outline: outline, query: query, sort: sort, model: model, toggle: toggle)
        case .failed:
            TitleMatches(outline: outline, query: query, sort: sort, model: model, toggle: toggle)
        }
    }
}

/// The task hits of a search (TP056), after desktop's command palette: a
/// "Tasks" group whose rows open the task's detail (`openTaskId`).
struct TaskSearchResults: View {
    let hits: [SearchResult]
    /// Absent outside the vault shell; the rows then draw without an action.
    @Environment(TasksRouter.self) private var router: TasksRouter?

    var body: some View {
        if !hits.isEmpty {
            Section {
                ForEach(hits, id: \.id) { hit in
                    Button {
                        Telemetry.shared.track(.searchResultOpened, surface: .search, action: "opened", objectType: "task")
                        router?.openTask(hit.id)
                    } label: {
                        TaskSearchHitLabel(hit: hit)
                    }
                    .buttonStyle(.plain)
                    .pointerHover(.row)
                    .disabled(router == nil)
                    .accessibilityHint(TasksCopy.openInTasks)
                    .accessibilityIdentifier("tasks.search.result")
                }
            } header: {
                Text(TasksCopy.searchTasksSection)
                    .accessibilityAddTraits(.isHeader)
            }
        }
    }
}

/// The pre-index behaviour, kept as the fallback: titles, matched in memory.
struct TitleMatches: View {
    let outline: VaultOutline
    let query: String
    let sort: BrowseSort
    let model: VaultBrowseViewModel
    let toggle: (String) -> Void

    var body: some View {
        let hits = outline.searchRows(query: query, sort: sort)
        if hits.isEmpty {
            ContentUnavailableView.search(text: query)
                .listRowSeparator(.hidden)
        } else {
            ForEach(hits) { row in
                BrowseRowView(row: row, toggle: toggle, model: model)
            }
        }
    }
}

/// One row of the tree, drawn as desktop's Collections tree draws it: a
/// chevron slot, an icon slot (the stored emoji, or a folder or page glyph),
/// the name, and a trailing count or arrow. A folder toggles in place and
/// becomes the selected row; the selected folder carries an arrow that opens
/// it on its own screen, the phone's stand-in for desktop's hover-only
/// "open folder view" button.
struct BrowseRowView: View {
    let row: BrowseRow
    let toggle: (String) -> Void
    let model: VaultBrowseViewModel
    var selectedFolder: String?
    var openFolder: ((String) -> Void)?
    /// Pushes a note by id, for a folder menu's "New note".
    var openNote: ((String) -> Void)?
    /// Opens or closes several folders at once, for the folder menu.
    var setExpanded: (([String], Bool) -> Void)?
    @AppStorage(NoteRowStyle.storageKey) private var rowStyle: NoteRowStyle = .compact

    private var isSelected: Bool {
        if case let .folder(path, _, _, _, _) = row.kind { return path == selectedFolder }
        return false
    }

    var body: some View {
        content
            .listRowInsets(EdgeInsets(
                top: 0,
                leading: Tokens.Space.small,
                bottom: 0,
                trailing: Tokens.Space.small
            ))
            .listRowSeparator(.hidden)
            .listRowBackground(
                RoundedRectangle(cornerRadius: Tokens.Radius.small)
                    .fill(isSelected ? Tokens.Canvas.surface.color : .clear)
                    .padding(.horizontal, Tokens.Space.small)
            )
    }

    @ViewBuilder
    private var content: some View {
        switch row.kind {
        case let .folder(path, icon, noteCount, hasContents, isExpanded):
            HStack(spacing: 0) {
                Button { toggle(path) } label: {
                    TreeRowLabel(
                        depth: row.depth,
                        disclosure: hasContents ? isExpanded : nil,
                        emoji: ProjectIconValue.emoji(icon),
                        symbol: "folder",
                        symbolTint: Tokens.Text.secondary.color,
                        title: row.title,
                        isPlaceholderTitle: row.isPlaceholderTitle,
                        isEmphasized: isSelected
                    ) {
                        // Only where it is not already on screen: an open
                        // folder's notes are the rows underneath.
                        if !isExpanded, noteCount > 0, !isSelected {
                            Text(noteCount.formatted())
                                .font(Tokens.Typography.caption.font.monospacedDigit())
                                .foregroundStyle(Tokens.Text.tertiary.color)
                        }
                    }
                }
                .buttonStyle(.plain)
                .pointerHover(.row)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    noteCount > 0 ? String(localized: "\(row.title), \(noteCount) notes") : row.title
                )
                // Said in words rather than as a trait: `AccessibilityTraits`
                // has no expanded state.
                .accessibilityValue(
                    hasContents
                        ? (isExpanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
                        : ""
                )
                .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
                .accessibilityAction(named: "Open folder") { openFolder?(path) }
                if isSelected, let openFolder {
                    Button { openFolder(path) } label: {
                        Image(systemName: "arrow.forward")
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.tertiary.color)
                            .frame(minWidth: Tokens.Size.minimumHitArea, minHeight: Tokens.Size.minimumHitArea)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .pointerHover(.glyph)
                    .accessibilityLabel("Open folder")
                }
            }
            .contentShape(.rect)
            .modifier(FolderRowActions(
                context: FolderRowContext(
                    path: path,
                    title: row.title,
                    openFolder: openFolder,
                    openNote: openNote,
                    setExpanded: setExpanded
                ),
                model: model
            ))
        case let .note(note):
            // `NavigationLink(value:)` and not `NavigationLink(destination:)`:
            // a value push resolves against the **one** registration in
            // `NotesListView.body`, which is what lets a restored path reach
            // the same screen without a row existing.
            NavigationLink(value: NoteRoute(id: note.id)) {
                NoteRowLabel(row: row, note: note, style: rowStyle, detail: model.details[note.id])
            }
            .navigationLinkIndicatorVisibility(.hidden)
            .modifier(NoteRowActions(note: note, model: model))
            .modifier(NoteDragSource(note: note, model: model))
        }
    }
}

/// One note line: the note's emoji, or a page glyph, and its title; in the
/// detailed style (#6317), its date, tags and preview around the title.
struct NoteRowLabel: View {
    let row: BrowseRow
    let note: NoteSummary
    var style: NoteRowStyle = .compact
    var detail: NoteRowDetail?

    var body: some View {
        switch style {
        case .compact:
            TreeRowLabel(
                depth: row.depth,
                disclosure: nil,
                emoji: ProjectIconValue.emoji(note.emoji),
                symbol: "doc",
                symbolTint: Tokens.Text.tertiary.color,
                title: row.title,
                isPlaceholderTitle: row.isPlaceholderTitle,
                isEmphasized: false
            ) { EmptyView() }
        case .detailed:
            TreeRowLabel(
                depth: row.depth,
                disclosure: nil,
                emoji: ProjectIconValue.emoji(note.emoji),
                symbol: "doc",
                symbolTint: Tokens.Text.tertiary.color,
                alignment: .top,
                title: {
                    NoteRowDetailStack(
                        title: row.title,
                        isPlaceholderTitle: row.isPlaceholderTitle,
                        date: NoteRowDetail.date(note.modifiedAt ?? note.createdAt),
                        detail: detail
                    )
                },
                trailing: { EmptyView() }
            )
        }
    }
}

/// The shared row layout, from the Paper "Notes \u{2014} List" artboard: 16pt a
/// level, a 16pt chevron slot, a 20pt icon slot and 6pt before the name.
/// `disclosure` is `nil` for a row with nothing to open, which keeps an empty
/// chevron slot so every icon in a level lines up.
/// `title` is the name by default (`TreeRowTitle`); a detailed note row puts
/// its own column there.
struct TreeRowLabel<Title: View, Trailing: View>: View {
    let depth: Int
    let disclosure: Bool?
    /// Drawn instead of `symbol` when present. `icon:` and `custom:` values
    /// from desktop are not emoji and fall back to the glyph, as a project's
    /// icon does (`ProjectIconValue`).
    let emoji: String?
    let symbol: String
    let symbolTint: Color
    /// How the chevron and icon line up with a title taller than one line.
    var alignment: VerticalAlignment = .center
    @ViewBuilder let title: () -> Title
    @ViewBuilder let trailing: () -> Trailing

    @ScaledMetric(relativeTo: .subheadline) private var indent: CGFloat = 16
    @ScaledMetric(relativeTo: .subheadline) private var chevronSlot: CGFloat = 16
    @ScaledMetric(relativeTo: .subheadline) private var iconSlot: CGFloat = 20
    @ScaledMetric(relativeTo: .subheadline) private var titleGap: CGFloat = 6
    /// Past this many levels the indentation stops growing, so a deep tree
    /// does not push its names off the edge at large Dynamic Type sizes.
    private var indentLimit: Int { 6 }

    var body: some View {
        HStack(alignment: alignment, spacing: 0) {
            Group {
                if let disclosure {
                    Image(systemName: "chevron.forward")
                        .font(Tokens.Typography.caption.font.weight(.semibold))
                        .foregroundStyle(Tokens.Text.tertiary.color)
                        .rotationEffect(.degrees(disclosure ? 90 : 0))
                } else {
                    Color.clear
                }
            }
            .frame(width: chevronSlot)
            .accessibilityHidden(true)
            Group {
                if let emoji {
                    Text(emoji).font(Tokens.Typography.supporting.font)
                } else {
                    Image(systemName: symbol)
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(symbolTint)
                }
            }
            .frame(width: iconSlot)
            .accessibilityHidden(true)
            title()
                .padding(.leading, titleGap)
            Spacer(minLength: Tokens.Space.tight)
            trailing()
        }
        .padding(.leading, Tokens.Space.small + indent * CGFloat(min(depth, indentLimit)))
        .padding(.trailing, Tokens.Space.tight)
        .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea, alignment: .leading)
        .contentShape(.rect)
        .multilineTextAlignment(.leading)
        .accessibilityElement(children: .combine)
    }
}

extension TreeRowLabel where Title == TreeRowTitle {
    /// The one-line row: a name, regular, or medium when emphasized.
    init(
        depth: Int,
        disclosure: Bool?,
        emoji: String?,
        symbol: String,
        symbolTint: Color,
        title: String,
        isPlaceholderTitle: Bool,
        isEmphasized: Bool,
        @ViewBuilder trailing: @escaping () -> Trailing
    ) {
        self.init(
            depth: depth,
            disclosure: disclosure,
            emoji: emoji,
            symbol: symbol,
            symbolTint: symbolTint,
            title: { TreeRowTitle(text: title, isPlaceholder: isPlaceholderTitle, isEmphasized: isEmphasized) },
            trailing: trailing
        )
    }
}

/// A tree row's name on one line.
struct TreeRowTitle: View {
    let text: String
    let isPlaceholder: Bool
    let isEmphasized: Bool

    var body: some View {
        Text(text)
            .font(Tokens.Typography.supporting.font.weight(isEmphasized ? .medium : .regular))
            .foregroundStyle(isPlaceholder ? Tokens.Text.secondary.color : Tokens.Text.primary.color)
            .lineLimit(1)
    }
}

/// A vault that really holds nothing.
///
/// Not the same screen as a read that failed, and it promises no mechanism
/// this build has: there is no note creation on iOS, so it offers none
/// (`DESIGN.md` §"Error copy, in detail", spec-defect 111).
struct EmptyVaultNotice: View {
    var body: some View {
        ContentUnavailableView {
            Label("No notes in this vault", systemImage: "tray")
        } description: {
            Text("This \(ThisDevice.noun) holds no notes and no folders for this vault yet.")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
