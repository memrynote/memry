import MemryCore
import SwiftUI

// Quick Open keeps the caret in the field. Return opens the best hit until
// the user moves the highlight with the arrow keys.

/// How the ⌘P command palette is shown: a sheet at compact width, the
/// palette at regular width.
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

struct SearchPaletteFrame<Results: View>: View {
    @Binding var query: String
    var isFocused: FocusState<Bool>.Binding
    let model: VaultSearchViewModel?
    let opened: RecentNotesViewModel?
    let move: (Int) -> Void
    let submit: () -> Void
    let close: () -> Void
    @ViewBuilder let results: () -> Results

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        GeometryReader { proxy in
            // Windowed iPad controls extend below the status bar, over the leading button.
            let top = proxy.safeAreaInsets.top
            let needsClearance = top > 0 && top < Tokens.Size.minimumHitArea
            ZStack(alignment: .top) {
                Color.black.opacity(scheme == .dark ? 0.42 : 0.14)
                    .background {
                        if !reduceTransparency {
                            Rectangle().fill(.ultraThinMaterial)
                        }
                    }
                    .ignoresSafeArea()
                    .onTapGesture(perform: close)
                    .accessibilityHidden(true)
                VStack(spacing: 0) {
                    field.layoutPriority(1)
                    Divider()
                    results()
                }
                .frame(maxWidth: Tokens.Size.palette)
                .background(scheme == .dark ? Tokens.Canvas.surface.color : Tokens.Canvas.background.color)
                .clipShape(.rect(cornerRadius: 22))
                .shadow(color: .black.opacity(0.13), radius: 20, y: 10)
                .padding(.horizontal, 10)
                .padding(.vertical, Tokens.Space.small)
                .padding(.top, needsClearance ? Tokens.Size.minimumHitArea : 0)
                .accessibilityElement(children: .contain)
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape, close)
                .accessibilityIdentifier("search.palette")
            }
        }
    }

    private var field: some View {
        HStack(spacing: 0) {
            if let model {
                SearchFilterMenu(filters: model.filters, apply: model.apply, opened: opened)
            }
            TextField(
                GlobalSearchCopy.prompt, text: $query,
                prompt: Text(GlobalSearchCopy.prompt).foregroundColor(Tokens.Text.secondary.color)
            )
                .textFieldStyle(.plain)
                .tint(Tokens.Tint.base.color)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused(isFocused)
                .onSubmit(submit)
                .onKeyPress(.downArrow) { move(1); return .handled }
                .onKeyPress(.upArrow) { move(-1); return .handled }
                .onKeyPress(.return) { submit(); return .handled }
                .accessibilityIdentifier("search.palette.field")
            if !query.isEmpty {
                Button {
                    query = ""
                    isFocused.wrappedValue = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .foregroundStyle(.tertiary)
                        .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                }
                .accessibilityLabel("Clear query")
                .accessibilityIdentifier("search.clear")
            }
            Button(action: close) {
                if typeSize.isAccessibilitySize {
                    Image(systemName: "xmark")
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .accessibilityLabel("Cancel")
                } else {
                    Text("Cancel")
                }
            }
            .frame(minWidth: Tokens.Size.minimumHitArea, minHeight: Tokens.Size.minimumHitArea)
            .foregroundStyle(Tokens.Text.secondary.color)
            .keyboardShortcut(.cancelAction)
            .accessibilityIdentifier("search.close")
        }
        .buttonStyle(.plain)
        .font(.body)
        .padding(.leading, 5)
        .padding(.trailing, Tokens.Space.inset)
        .frame(minHeight: 56)
    }
}

/// The command palette’s regular-width panel.
struct PaletteFrame<Panel: View>: View {
    /// Names the panel for accessibility: `<prefix>.palette`.
    let prefix: String
    let close: () -> Void
    /// The panel's rows, given the window's height to cap a list by.
    @ViewBuilder let panel: (CGFloat) -> Panel

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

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
                .frame(width: min(Tokens.Size.palette, proxy.size.width - 2 * Tokens.Space.inset))
                .background(Tokens.Canvas.background.color)
                .clipShape(.rect(cornerRadius: Tokens.Radius.card))
                .overlay {
                    RoundedRectangle(cornerRadius: Tokens.Radius.card)
                        .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                }
                .shadow(color: .black.opacity(0.2), radius: 24, y: 8)
                .padding(.top, horizontalSizeClass == .compact ? Tokens.Space.small : proxy.size.height * 0.14)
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
    /// Names the field `<prefix>.palette.field` and its close button
    /// `<prefix>.close`.
    let prefix: String
    let prompt: String
    var systemImage = "magnifyingglass"
    let submitLabel: SubmitLabel
    @Binding var query: String
    var isFocused: FocusState<Bool>.Binding
    let move: (Int) -> Void
    let submit: () -> Void
    let close: () -> Void
    @ViewBuilder var accessory: () -> Accessory

    var body: some View {
        HStack(spacing: Tokens.Space.medium) {
            Image(systemName: systemImage)
                .foregroundStyle(Tokens.Text.tertiary.color)
                .accessibilityHidden(true)
            TextField(prompt, text: $query)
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
            accessory()
            Button(role: .close, action: close)
                .labelStyle(.iconOnly)
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier("\(prefix).close")
        }
        .padding(.horizontal, Tokens.Space.inset)
        .frame(minHeight: Tokens.Size.minimumHitArea + Tokens.Space.medium)
    }
}
