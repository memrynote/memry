import MemryCore
import SwiftUI

// Quick Open uses the palette at both widths. Results, recents and routes
// belong to GlobalSearchSheet.
//
// **Keyboard.** The field keeps focus. ↓ and ↑ move the highlighted row,
// Return opens it, and Esc (`⌘.` on the simulator) closes the palette. A
// new result list highlights its first row, so Return alone opens the best
// hit.

/// How the command palette is shown at compact and regular widths.
enum SearchPresentation {
    case sheet, palette
}

/// The palette's keyboard selection: the highlighted row's `SearchRowKey`,
/// `nil` while there is no row.
struct SearchPaletteHighlight {
    let key: String?
}

extension EnvironmentValues {
    /// `nil` in the sheet, which highlights nothing and keeps its row
    /// backgrounds.
    @Entry var searchHighlight: SearchPaletteHighlight?
}

/// The key the palette highlights a row by. Ids of different kinds may
/// coincide, so the kind is part of it.
enum SearchRowKey {
    static func of(_ hit: SearchResult) -> String { "\(hit.kind)/\(hit.id)" }
}

extension View {
    /// Marks a result or recent row for the palette's keyboard selection.
    func searchRow(_ key: String) -> some View {
        modifier(SearchRowHighlight(key: key))
    }
}

private struct SearchRowHighlight: ViewModifier {
    let key: String
    @Environment(\.searchHighlight) private var highlight

    func body(content: Content) -> some View {
        let isHighlighted = highlight?.key == key
        content
            .id(key)
            .listRowBackground(highlight.map { _ in
                ZStack {
                    Tokens.Canvas.background.color
                    if isHighlighted { SelectedRowFill() }
                }
            })
            .accessibilityAddTraits(isHighlighted ? .isSelected : [])
    }
}

/// The search palette: the field and the scope picker over the results, in
/// the palette family's frame.
struct SearchPaletteFrame<Results: View>: View {
    @Binding var query: String
    var isFocused: FocusState<Bool>.Binding
    let model: VaultSearchViewModel?
    let move: (Int) -> Void
    let submit: () -> Void
    let close: () -> Void
    @ViewBuilder let results: () -> Results

    var body: some View {
        PaletteFrame(prefix: "search", close: close, nearTop: true) { windowHeight in
            PaletteField(
                prefix: "search", prompt: GlobalSearchCopy.prompt, submitLabel: .search,
                query: $query, isFocused: isFocused, move: move, submit: submit, close: close,
                style: .quickOpen
            ) {
                if !query.isEmpty {
                    Button {
                        query = ""
                        isFocused.wrappedValue = true
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear query")
                    .accessibilityIdentifier("search.clear")
                }
                if let model {
                    SearchFilterMenu(filters: model.filters, apply: model.apply)
                        .labelStyle(.iconOnly)
                }
            }
            Divider()
            results()
                .scrollContentBackground(.hidden)
                .frame(height: PaletteFrameHeight.list(in: windowHeight))
        }
    }
}

/// The palette family's frame (`DESIGN.md` › Tablet › Search): a dimmed
/// window, and a panel about 600pt wide centred near the top. Search and the
/// `⌘P` command palette (#4379) share it.
struct PaletteFrame<Panel: View>: View {
    /// Names the panel for accessibility: `<prefix>.palette`.
    let prefix: String
    let close: () -> Void
    var nearTop = false
    /// The panel's rows, given the window's height to cap a list by.
    @ViewBuilder let panel: (CGFloat) -> Panel

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .top) {
                // Desktop's overlay: black at 20% in light, 50% in dark.
                Color.black.opacity(colorScheme == .dark ? 0.5 : 0.2)
                    .ignoresSafeArea()
                    .onTapGesture(perform: close)
                    .accessibilityHidden(true)
                VStack(spacing: 0) {
                    panel(proxy.size.height)
                }
                .frame(width: max(0, min(Tokens.Size.palette, proxy.size.width - 2 * Tokens.Space.inset)))
                .background(Tokens.Canvas.background.color)
                .clipShape(.rect(cornerRadius: Tokens.Radius.card))
                .overlay {
                    RoundedRectangle(cornerRadius: Tokens.Radius.card)
                        .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                }
                .shadow(color: .black.opacity(0.2), radius: 24, y: 8)
                .padding(.top, nearTop ? Tokens.Space.medium : proxy.size.height * 0.14)
                .accessibilityElement(children: .contain)
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape, close)
                .accessibilityIdentifier("\(prefix).palette")
            }
        }
    }
}

enum PaletteFrameHeight {
    /// A palette list's height, desktop's `h-[min(452px,60vh)]`.
    static func list(in windowHeight: CGFloat) -> CGFloat {
        min(452, windowHeight * 0.6)
    }
}

/// A palette's field. It keeps focus: ↓ and ↑ move the highlighted row,
/// Return runs it, and Esc (`⌘.` on the simulator) closes.
struct PaletteField<Accessory: View>: View {
    enum Style { case standard, quickOpen }

    /// Names the field `<prefix>.palette.field` and its close button
    /// `<prefix>.close`.
    let prefix: String
    let prompt: String
    let submitLabel: SubmitLabel
    @Binding var query: String
    var isFocused: FocusState<Bool>.Binding
    let move: (Int) -> Void
    let submit: () -> Void
    let close: () -> Void
    var style: Style = .standard
    @ViewBuilder var accessory: () -> Accessory

    var body: some View {
        HStack(spacing: Tokens.Space.medium) {
            chrome {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(Tokens.Text.tertiary.color)
                    .accessibilityHidden(true)
            }
            TextField(prompt, text: $query, prompt: style == .quickOpen
                ? Text(prompt).foregroundColor(Tokens.Text.secondary.color) : nil)
                .textFieldStyle(.plain)
                .font(Tokens.Typography.body.font)
                .autocorrectionDisabled()
                .submitLabel(submitLabel)
                .focused(isFocused)
                .onSubmit(submit)
                .onKeyPress(.downArrow) { move(1); return .handled }
                .onKeyPress(.upArrow) { move(-1); return .handled }
                .onKeyPress(.return) { submit(); return .handled }
                .accessibilityIdentifier("\(prefix).palette.field")
            chrome(accessory)
            chrome {
                Button(role: .close, action: close)
                    .labelStyle(.iconOnly)
                    .frame(minWidth: closeHitArea, minHeight: closeHitArea)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("\(prefix).close")
            }
        }
        .padding(.horizontal, Tokens.Space.inset)
        .frame(minHeight: Tokens.Size.minimumHitArea + Tokens.Space.medium)
    }

    private var closeHitArea: CGFloat? { style == .quickOpen ? Tokens.Size.minimumHitArea : nil }

    @ViewBuilder private func chrome<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        if style == .quickOpen {
            content().dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        } else {
            content()
        }
    }
}
