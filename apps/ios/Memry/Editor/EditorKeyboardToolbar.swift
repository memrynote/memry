//
//  EditorKeyboardToolbar.swift
//  The toolbar above the keyboard, and the panels that replace the keyboard.
//
//  `DESIGN.md` "Notes and editor": editor controls move into native
//  navigation or an input accessory instead of reproducing desktop's floating
//  chrome. Every control is a word to VoiceOver and keeps a 44pt hit area.
//

import SwiftUI

/// The toolbar's items. `pinned` stay in view at the row's leading edge;
/// `scrolling(for:)` is the rest, in the order the scrolling row draws them.
enum EditorToolbarItem: String, CaseIterable, Identifiable {
    case insert, format, mention, tag, wikiLink, attach, turnInto, undo, redo
    case indent, outdent, moveDown, moveUp, more

    var id: String { rawValue }

    /// Indent and outdent never scroll away: at the end of a long row, users
    /// did not find them. They are always drawn and are disabled where the
    /// block cannot nest (`BlockSiblings`), as the block menu's entries are.
    static let pinned: [EditorToolbarItem] = [.indent, .outdent]

    /// The moves a list item is edited with most.
    static let listMoves: [EditorToolbarItem] = [.moveDown, .moveUp]

    /// List-like blocks, whose scrolling row leads with `listMoves`.
    static let listKinds: Set<String> = ["bulletListItem", "numberedListItem", "checkListItem", "toggleListItem"]

    /// Every item that is not pinned, once. In a list item the moves come
    /// first, before `+`; everything else keeps its relative order.
    static func scrolling(for kind: String?) -> [EditorToolbarItem] {
        let rest = allCases.filter { !pinned.contains($0) }
        guard let kind, listKinds.contains(kind) else { return rest }
        return listMoves + rest.filter { !listMoves.contains($0) }
    }
}

/// The accessory row, with the `[[` / `@` / `#` menu above it when one is
/// open. `Aa`, or a non-empty selection, slides the format row in over the
/// main row. Capped at the reading measure and centred, so a wide window
/// does not draw a window-wide band of glass (`DESIGN.md` › Tablet).
struct EditorKeyboardToolbar: View {
    let session: EditorSession
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The toolbar row's top on screen, once it has held there
    /// (`SuggestionMenuHeight.settle`).
    @State private var rowTop: CGFloat?
    /// Where the last layout put the row.
    @State private var laidOutRowTop: CGFloat?

    private var showsFormat: Bool { session.formatting && session.panel == .none }

    private var menuHeight: CGFloat {
        SuggestionMenuHeight.max(
            rowTop: rowTop, safeTop: session.field?.textView.window?.safeAreaInsets.top ?? 0
        )
    }

    var body: some View {
        GlassEffectContainer(spacing: Tokens.Space.small) {
            VStack(spacing: Tokens.Space.small) {
                if !session.suggestions.isEmpty {
                    EditorSuggestionList(session: session, maxHeight: menuHeight)
                        .chromeGlass(in: .rect(cornerRadius: Tokens.Size.minimumHitArea / 2))
                } else if !session.tagSuggestions.isEmpty {
                    TagSuggestionList(session: session, maxHeight: menuHeight)
                        .chromeGlass(in: .rect(cornerRadius: Tokens.Size.minimumHitArea / 2))
                }
                HStack(spacing: Tokens.Space.small) {
                    ZStack {
                        if showsFormat {
                            EditorFormatRow(session: session)
                                .transition(slide(from: .trailing))
                        } else {
                            EditorMainRow(session: session)
                                .transition(slide(from: .leading))
                        }
                    }
                    .animation(reduceMotion ? nil : .snappy, value: showsFormat)
                    .padding(.vertical, Tokens.Space.tight)
                    .clipShape(.capsule)
                    .chromeGlass(in: .capsule)
                    // Hiding the keyboard does nothing for a hardware one,
                    // and drops the caret.
                    if session.panel == .insert || !session.hardwareKeyboard.attached {
                        trailingButton
                            .padding(Tokens.Space.tight)
                            .chromeGlass(in: .circle)
                    }
                }
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { laidOutRowTop = $0 }
                .task(id: laidOutRowTop) {
                    try? await Task.sleep(for: SuggestionMenuHeight.settle)
                    guard !Task.isCancelled else { return }
                    rowTop = laidOutRowTop
                }
            }
            .measuredColumn(Tokens.Size.reading)
            .padding(.horizontal, Tokens.Space.small)
            .padding(.top, Tokens.Space.small)
            .padding(.bottom, Tokens.Space.tight)
        }
        .fixedSize(horizontal: false, vertical: true)
        .font(Tokens.Typography.body.font)
        .foregroundStyle(Tokens.Text.primary.color)
        .tint(Tokens.Text.primary.color)
    }

    /// A slide within the capsule, or a fade under Reduce Motion. `leading`
    /// and `trailing` mirror in right-to-left.
    private func slide(from edge: Edge) -> AnyTransition {
        reduceMotion ? .opacity : .move(edge: edge).combined(with: .opacity)
    }

    /// Its own glass circle, apart from the row: back to the keyboard while
    /// the insert grid is open, otherwise hide the keyboard.
    @ViewBuilder private var trailingButton: some View {
        if session.panel == .insert {
            ToolbarGlyph(symbol: "chevron.down", label: String(localized: "Back to the keyboard"), selected: false) {
                session.show(.none)
            }
        } else {
            ToolbarGlyph(
                symbol: "keyboard.chevron.compact.down", label: String(localized: "Hide the keyboard"),
                selected: false
            ) {
                session.dismissKeyboard()
            }
        }
    }
}

/// Indent and outdent pinned at the leading edge, a hairline, then a
/// horizontally scrolling row of every other item, in
/// `EditorToolbarItem.scrolling(for:)`.
/// The scrolling row returns to its leading edge when the order changes, so a
/// list item's moves are in view at once.
private struct EditorMainRow: View {
    let session: EditorSession

    var body: some View {
        let items = session.toolbarItems
        HStack(spacing: 0) {
            ForEach(EditorToolbarItem.pinned) { itemView($0) }
            // Where the row starts scrolling, so the row's items do not seem
            // to slide under the pinned two.
            Divider().frame(height: Tokens.Size.minimumHitArea / 2)
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 0) {
                        ForEach(items) { item in
                            itemView(item).id(item)
                        }
                    }
                }
                .onChange(of: items) { _, next in
                    if let first = next.first { proxy.scrollTo(first, anchor: .leading) }
                }
            }
        }
        .padding(.horizontal, Tokens.Space.tight)
    }

    @ViewBuilder private func itemView(_ item: EditorToolbarItem) -> some View {
        switch item {
        case .insert:
            ToolbarGlyph(
                symbol: "plus", label: String(localized: "Insert a block"),
                selected: session.panel == .insert
            ) {
                session.show(.insert)
            }
        case .format:
            ToolbarText(text: "Aa", label: String(localized: "Text formatting")) { session.showFormatting(true) }
        case .mention:
            ToolbarText(text: "@", label: String(localized: "Mention a date or note")) { session.startTrigger("@") }
        case .tag:
            ToolbarText(text: "#", label: String(localized: "Add a tag")) { session.startTrigger("#") }
        case .wikiLink:
            ToolbarText(text: "[[", label: String(localized: "Link to note")) { session.startWikiLink() }
        case .attach:
            if session.attach != nil {
                AttachmentMenu(attach: session.openAttachment, scansText: session.scansText)
            }
        case .turnInto:
            TurnIntoButton(session: session)
        case .undo:
            ToolbarGlyph(
                symbol: "arrow.uturn.backward", label: String(localized: "Undo"),
                selected: false
            ) { session.undo() }
                .disabled(!session.canUndo)
        case .redo:
            ToolbarGlyph(
                symbol: "arrow.uturn.forward", label: String(localized: "Redo"),
                selected: false
            ) { session.redo() }
                .disabled(!session.canRedo)
        case .indent:
            ToolbarGlyph(
                symbol: "increase.indent", label: String(localized: "Indent"),
                selected: false
            ) { session.nest(true) }
                .disabled(!session.canIndent)
        case .outdent:
            ToolbarGlyph(
                symbol: "decrease.indent", label: String(localized: "Outdent"),
                selected: false
            ) { session.nest(false) }
                .disabled(!session.canOutdent)
        case .moveDown:
            ToolbarGlyph(symbol: "arrow.down", label: String(localized: "Move block down"), selected: false) {
                session.focusedRunner?.moveDown()
            }
            .disabled(session.focusedSiblings.next == nil)
        case .moveUp:
            ToolbarGlyph(symbol: "arrow.up", label: String(localized: "Move block up"), selected: false) {
                session.focusedRunner?.moveUp()
            }
            .disabled(session.focusedSiblings.previous == nil)
        case .more:
            BlockMoreMenu(session: session)
        }
    }
}

/// The format slide: back, the marks, a link and code over the selection.
/// With no selection there is nothing to format, so the marks are disabled
/// rather than doing nothing.
private struct EditorFormatRow: View {
    let session: EditorSession

    var body: some View {
        HStack(spacing: 0) {
            ToolbarGlyph(symbol: "chevron.backward", label: String(localized: "Back to the toolbar"), selected: false) {
                session.showFormatting(false)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0) {
                    ForEach(EditorMarks.all, id: \.id) { mark in
                        ToolbarGlyph(
                            symbol: mark.symbol, label: mark.name,
                            selected: session.selectionMarks.contains(mark.id)
                        ) { session.toggleMark(mark.id) }
                    }
                    LinkMarkButton(session: session)
                    ToolbarGlyph(
                        symbol: "chevron.left.forwardslash.chevron.right", label: String(localized: "Code"),
                        selected: session.selectionMarks.contains("code")
                    ) { session.toggleMark("code") }
                }
                .disabled(!session.hasSelection)
                .accessibilityHint(session.hasSelection ? "" : String(localized: "Select text to format it"))
            }
        }
        .padding(.horizontal, Tokens.Space.tight)
    }
}

/// The caret's block type: opens the block panel, turn into and colours.
private struct TurnIntoButton: View {
    let session: EditorSession

    var body: some View {
        let name = InsertableBlock.chip(kind: session.focusedKind, level: session.focusedLevel)
        ToolbarGlyph(symbol: "return", label: String(localized: "Turn into"), selected: session.panel == .block) {
            session.show(.block)
        }
        .accessibilityValue(name)
        .accessibilityHint("Turn this block into another type or colour it")
    }
}

/// The `...` menu: the focused block's own actions, as desktop's block menu
/// offers them.
private struct BlockMoreMenu: View {
    let session: EditorSession

    var body: some View {
        let runner = session.focusedRunner
        Menu {
            if let runner {
                if runner.target.isChecklistItem {
                    Button(
                        runner.target.isCanceled ? TasksCopy.restoreChecklistItem : TasksCopy.cancelChecklistItem,
                        systemImage: runner.target.isCanceled ? "arrow.uturn.backward.circle" : "xmark.circle"
                    ) {
                        runner.toggleCanceled()
                    }
                }
                Button("Duplicate", systemImage: "plus.square.on.square") { runner.duplicate() }
                if session.canMoveToNote {
                    Button("Move to\u{2026}", systemImage: "arrow.right.doc.on.clipboard") {
                        session.requestMoveToNote()
                    }
                }
                if session.canMoveToJournal {
                    Button(TasksCopy.moveToJournalDay, systemImage: "calendar") {
                        session.requestMoveToJournal()
                    }
                }
                Button("Copy text", systemImage: "doc.on.doc") { session.copyFocusedText() }
                if runner.target.canColour {
                    BlockColourMenu(
                        runner: runner, title: String(localized: "Text colour"), prop: "textColor", symbol: "character"
                    )
                    BlockColourMenu(
                        runner: runner, title: String(localized: "Background colour"),
                        prop: "backgroundColor", symbol: "paintbrush"
                    )
                }
                Section {
                    Button("Delete", systemImage: "trash", role: .destructive) { runner.delete() }
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .disabled(runner == nil)
        .accessibilityLabel("More block actions")
    }
}

/// The paperclip: where an attachment comes from.
private struct AttachmentMenu: View {
    let attach: (EditorAttachmentSource) -> Void
    /// The system's Scan Text can start at the caret: no camera, or camera
    /// access off, hides it rather than offering a camera that never opens.
    let scansText: Bool

    var body: some View {
        Menu {
            Button("Photos", systemImage: "photo.on.rectangle") { attach(.photos) }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button("Camera", systemImage: "camera") { attach(.camera) }
            }
            Button("Files", systemImage: "folder") { attach(.files) }
            // Scan document is offered without a camera too: Lens falls back to
            // recognizing text in a chosen photo.
            Section {
                Button("Scan document", systemImage: "doc.viewfinder") { attach(.scan) }
                if scansText {
                    Button("Scan text", systemImage: "text.viewfinder") { attach(.scanText) }
                }
            }
        } label: {
            Image(systemName: "paperclip")
                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .accessibilityLabel("Attach")
    }
}

/// The marks the format slide toggles, named as BlockNote names them.
enum EditorMarks {
    static let all: [(id: String, name: String, symbol: String)] = [
        ("bold", String(localized: "Bold"), "bold"),
        ("italic", String(localized: "Italic"), "italic"),
        ("underline", String(localized: "Underline"), "underline"),
        ("strike", String(localized: "Strikethrough"), "strikethrough"),
    ]
}

private struct ToolbarGlyph: View {
    let symbol: String
    let label: String
    let selected: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                .background(selected ? Tokens.Canvas.surface.color : .clear, in: .capsule)
                .foregroundStyle(isEnabled ? Tokens.Text.primary.color : Tokens.Text.tertiary.color)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .pointerHover(.glyph)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

private struct ToolbarText: View {
    let text: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(text)
                .font(Tokens.Typography.recoveryMaterial.font)
                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .pointerHover(.glyph)
        .accessibilityLabel(label)
    }
}

/// A link over the selection, asked for by address.
private struct LinkMarkButton: View {
    let session: EditorSession

    var body: some View {
        ToolbarGlyph(
            symbol: "link", label: String(localized: "Add a link"),
            selected: session.selectionMarks.contains("link")
        ) {
            session.editLink()
        }
    }
}

/// The `#` menu rows: vault tags, then a create row.
private struct TagSuggestionList: View {
    let session: EditorSession
    let maxHeight: CGFloat

    var body: some View {
        SuggestionScroll(session: session, maxHeight: maxHeight) {
            ForEach(Array(session.tagSuggestions.enumerated()), id: \.element.id) { index, item in
                    Button {
                        session.chooseTag(item)
                    } label: {
                        HStack(spacing: Tokens.Space.small) {
                            Image(systemName: item.isNew ? "plus" : "number")
                                .foregroundStyle(
                                    item.isNew
                                        ? Tokens.Text.secondary.color
                                        : Tokens.Palette.color(session.tagColors[item.tag.lowercased()], tag: item.tag)
                                )
                                .frame(width: Tokens.Space.inset)
                            Text(item.title).lineLimit(1)
                            Spacer()
                        }
                        .padding(.horizontal, Tokens.Space.medium)
                        .frame(minHeight: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .pointerHover(.row)
                    .accessibilityLabel(
                        item.isNew ? String(localized: "Create tag \(item.tag)") : String(localized: "Tag \(item.tag)")
                    )
                    .suggestionRow(index, session: session)
            }
        }
    }
}

/// The `[[` / `@` menu rows.
private struct EditorSuggestionList: View {
    let session: EditorSession
    let maxHeight: CGFloat

    /// A note row shows the note's emoji, as the notes list does.
    private func emoji(for item: EditorSuggestion) -> String? {
        // The target is a title or a path stem; its last segment is the title.
        guard case let .note(target, _) = item.kind else { return nil }
        return session.icons[String(target.split(separator: "/").last ?? "").lowercased()]
    }

    var body: some View {
        SuggestionScroll(session: session, maxHeight: maxHeight) {
            ForEach(Array(session.suggestions.enumerated()), id: \.element.id) { index, item in
                    Button {
                        session.choose(item)
                    } label: {
                        HStack(spacing: Tokens.Space.small) {
                            Group {
                                if let emoji = emoji(for: item) {
                                    Text(emoji)
                                } else {
                                    Image(systemName: item.symbol)
                                        .foregroundStyle(Tokens.Text.secondary.color)
                                }
                            }
                            .frame(width: Tokens.Space.inset)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(item.title).lineLimit(1)
                                if let subtitle = item.subtitle {
                                    Text(subtitle)
                                        .font(Tokens.Typography.caption.font)
                                        .foregroundStyle(Tokens.Text.secondary.color)
                                        .lineLimit(1)
                                }
                            }
                            Spacer()
                        }
                        .padding(.horizontal, Tokens.Space.medium)
                        .frame(minHeight: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .suggestionRow(index, session: session)
                    .pointerHover(.row)
            }
        }
    }
}

/// A suggestion menu's rows, scrolled to keep the highlighted one in view.
private struct SuggestionScroll<Rows: View>: View {
    let session: EditorSession
    let maxHeight: CGFloat
    @ViewBuilder let rows: Rows

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) { rows }
            }
            .onChange(of: session.highlighted) { _, row in proxy.scrollTo(row) }
        }
        .frame(maxHeight: maxHeight)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// How tall a suggestion menu may be. The menu sits above the toolbar row in
/// the keyboard's accessory, which grows upward from the keyboard, so four
/// rows ran off the top of a phone in landscape and its first rows could not
/// be reached (#4818). Four rows, or the room between the safe area's top and
/// the row, and never less than one row.
enum SuggestionMenuHeight {
    static let rows: CGFloat = Tokens.Size.minimumHitArea * 4

    /// How long the row holds its place before the cap follows it (#7285).
    /// A new menu height is laid out in the accessory's old frame before
    /// UIKit resizes it, and the keys hiding move the accessory off screen:
    /// for a layout pass the row sits elsewhere. A cap read from that pass
    /// gave the menu a new height, and its resize a new pass, so the keyboard
    /// relaid itself over and over. A real move, such as a rotation or a
    /// hardware keyboard, holds.
    static let settle: Duration = .milliseconds(150)

    /// `rowTop` is the toolbar row's top on screen, `nil` before layout.
    static func max(rowTop: CGFloat?, safeTop: CGFloat) -> CGFloat {
        guard let rowTop else { return rows }
        // The stack's spacing under the menu and the padding above it.
        let room = rowTop - safeTop - Tokens.Space.small * 2
        return min(rows, Swift.max(Tokens.Size.minimumHitArea, room))
    }
}

extension View {
    /// A menu row at `index`: highlighted for Return with a hardware
    /// keyboard, as desktop's menu highlights its row. The on-screen
    /// keyboard has no arrows, so its menus draw as before.
    fileprivate func suggestionRow(_ index: Int, session: EditorSession) -> some View {
        let highlighted = session.menuFollowsKeys && index == session.highlighted
        return id(index)
            .background(highlighted ? Tokens.Canvas.surface.color : .clear, in: .rect)
            .accessibilityAddTraits(highlighted ? .isSelected : [])
            .accessibilityIdentifier("editor.suggestion")
    }
}

/// What replaces the keyboard: the insert grid, or turn-into and colours.
struct EditorPanelView: View {
    /// The share of the window's height the panel may take.
    static let windowShare: CGFloat = 0.4

    /// The keyboard's height, capped at `windowShare` of the window, so a
    /// short Stage Manager window or a phone in landscape keeps the note in
    /// view. With no window yet, the keyboard's height.
    static func height(keyboard: CGFloat, window: CGFloat?) -> CGFloat {
        guard let window, window > 0 else { return keyboard }
        return min(keyboard, window * windowShare)
    }

    let session: EditorSession
    /// Grows with Dynamic Type, so a tile's title wraps rather than truncates.
    @ScaledMetric(relativeTo: .caption) private var tileWidth: CGFloat = 96

    private var columns: [GridItem] { [GridItem(.adaptive(minimum: tileWidth), spacing: Tokens.Space.small)] }
    private let swatchColumns = [GridItem(.adaptive(minimum: Tokens.Size.minimumHitArea), spacing: Tokens.Space.small)]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.medium) {
                switch session.panel {
                case .insert:
                    insertGrid
                case .block:
                    section(String(localized: "Turn into")) {
                        grid(InsertableBlock.all.map { ($0.name, $0.symbol) }, checked: currentBlock) {
                            session.turnInto(InsertableBlock.all[$0])
                        }
                    }
                    colours(prop: "textColor", title: String(localized: "Text colour"), fill: false) {
                        session.setBlockColor("textColor", $0)
                    }
                    colours(
                        prop: "backgroundColor",
                        title: String(localized: "Background", comment: "Block background colour"),
                        fill: true
                    ) { session.setBlockColor("backgroundColor", $0) }
                case .none:
                    EmptyView()
                }
            }
            .padding(Tokens.Space.medium)
        }
        .foregroundStyle(Tokens.Text.primary.color)
    }

    /// `BlockCatalog` by section, the slash menu's rows in its order, under a
    /// filter that hands over to the slash menu: the grid replaces the
    /// keyboard, so the query is typed after a `/` at the caret.
    @ViewBuilder private var insertGrid: some View {
        if session.focusedKind != "codeBlock" {
            Button {
                session.startTrigger("/")
            } label: {
                HStack(spacing: Tokens.Space.small) {
                    Image(systemName: "magnifyingglass")
                    Text("Filter blocks")
                    Spacer()
                }
                .foregroundStyle(Tokens.Text.secondary.color)
                .padding(.horizontal, Tokens.Space.medium)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .background(Tokens.Canvas.surface.color, in: .capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .pointerHover(.glyph)
            .accessibilityLabel("Filter blocks")
            .accessibilityHint("Opens the keyboard with the slash menu")
        }
        ForEach(session.gridSections, id: \.section) { group in
            section(group.section.title) {
                grid(group.rows.map { ($0.title, $0.symbol) }, checked: nil) {
                    session.chooseFromGrid(group.rows[$0])
                }
            }
        }
    }

    private var currentBlock: String? {
        InsertableBlock.all.first { $0.kind == session.focusedKind && ($0.level == nil || $0.level == session.focusedLevel) }?.name
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            Text(title)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func grid(
        _ tiles: [(title: String, symbol: String)], checked: String?, pick: @escaping (Int) -> Void
    ) -> some View {
        LazyVGrid(columns: columns, spacing: Tokens.Space.small) {
            ForEach(tiles.indices, id: \.self) { index in
                let tile = tiles[index]
                Button {
                    pick(index)
                } label: {
                    VStack(spacing: Tokens.Space.tight) {
                        Image(systemName: tile.symbol)
                        Text(tile.title)
                            .font(Tokens.Typography.caption.font)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(Tokens.Space.tight)
                    .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea * 1.5)
                    .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
                    .overlay(alignment: .topTrailing) {
                        if tile.title == checked {
                            Image(systemName: "checkmark")
                                .font(Tokens.Typography.caption.font)
                                .foregroundStyle(Tokens.Text.tint.color)
                                .padding(Tokens.Space.tight)
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .pointerHover(.card(radius: Tokens.Radius.control))
                .accessibilityLabel(tile.title)
                .accessibilityAddTraits(tile.title == checked ? [.isSelected] : [])
            }
        }
    }

    /// BlockNote's nine colours and `default`, the palette desktop offers.
    private func colours(prop: String?, title: String, fill: Bool, pick: @escaping (String) -> Void) -> some View {
        let current = prop.flatMap { session.focusedProps[$0] } ?? "default"
        return section(title) {
            // Wraps onto rows so every swatch is visible without sideways scrolling.
            LazyVGrid(columns: swatchColumns, alignment: .leading, spacing: Tokens.Space.small) {
                ForEach(["default"] + Tokens.Content.names, id: \.self) { name in
                        Button {
                            pick(name)
                        } label: {
                            Text("A")
                                .font(Tokens.Typography.body.font.weight(.semibold))
                                .foregroundStyle(fill ? Tokens.Text.primary.color : (Tokens.Content.ink(named: name)?.color ?? Tokens.Text.primary.color))
                                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                                .background(
                                    fill ? (Tokens.Content.fill(named: name)?.color ?? Tokens.Canvas.surface.color) : Tokens.Canvas.surface.color,
                                    in: .rect(cornerRadius: Tokens.Radius.control)
                                )
                                .overlay {
                                    if prop != nil, current == name {
                                        RoundedRectangle(cornerRadius: Tokens.Radius.control)
                                            .stroke(Tokens.Text.tint.color, lineWidth: 2)
                                    }
                                }
                        }
                        .buttonStyle(.plain)
                        .pointerHover(.card(radius: Tokens.Radius.control))
                        .accessibilityLabel(
                            "\(title): \(Tokens.colorDisplayName(name))"
                        )
                        .accessibilityAddTraits(prop != nil && current == name ? [.isSelected] : [])
                }
            }
        }
    }
}
