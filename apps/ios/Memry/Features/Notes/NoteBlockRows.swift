import MemryCore
import SwiftUI
import UIKit

// The rows one block kind draws, split from `NoteBlockView.swift`.

/// The body font, or nothing so the surrounding font shows through.
///
/// A modifier rather than `.font(nil)`: a `nil` font is not "inherit", it
/// resets to the system default and throws away the weight a header cell set.
struct BodyFont: ViewModifier {
    let skip: Bool

    func body(content: Content) -> some View {
        if skip {
            content
        } else {
            content.font(Tokens.Typography.body.font)
        }
    }
}

/// A block's declared ink, or nothing so the surrounding ink shows through.
struct BlockInk: ViewModifier {
    let color: Color?

    func body(content: Content) -> some View {
        if let color {
            content.foregroundStyle(color)
        } else {
            content
        }
    }
}

struct ListItemRow: View {
    let marker: String
    let text: AttributedString
    var alignment: TextAlignment = .leading

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Text(marker)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                // A fixed lane, so every marker in a list shares one edge.
                // Numbers past single digits need more than a bullet does.
                .frame(minWidth: Tokens.Space.inset, alignment: .trailing)
                // Hidden from VoiceOver but read in the value below, so the
                // position is spoken once rather than as a stray "3 dot".
                .accessibilityHidden(true)
            Text(text).multilineTextAlignment(alignment)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(String(text.characters))
        .accessibilityValue(marker.hasSuffix(".") ? String(localized: "Item \(String(marker.dropLast()))") : "")
    }
}

/// A toggle's summary line and the state the note was left in.
struct ToggleSummaryRow: View {
    let isOpen: Bool
    let text: AttributedString
    var alignment: TextAlignment = .leading
    var toggle: (() -> Void)?

    /// How much further than one indent step a toggle's children sit:
    /// past the chevron column and its gap to the summary, plus 4pt more.
    /// Desktop's offset: BlockNote's 20px chevron button puts the summary at
    /// 20px and a nested group's 24px margin puts the children at 24px.
    static let childShift = Tokens.Space.small + Tokens.Space.tight

    var body: some View {
        if let toggle {
            row
                .contentShape(.rect)
                .onTapGesture(perform: toggle)
                .accessibilityAddTraits(.isButton)
                .accessibilityHint(
                    isOpen ? String(localized: "Hides its contents") : String(localized: "Shows its contents")
                )
        } else {
            row
        }
    }

    private var row: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(minWidth: Tokens.Space.inset, alignment: .trailing)
                .accessibilityHidden(true)
            Text(text).multilineTextAlignment(alignment)
        }
        .accessibilityElement(children: .combine)
        // Said in words: the chevron is the only other cue, and a rotation is
        // never allowed to be the one that carries the state.
        .accessibilityValue(isOpen ? String(localized: "Expanded") : String(localized: "Collapsed"))
    }
}

struct CheckItemRow: View {
    let isChecked: Bool
    var isCanceled = false
    let text: AttributedString

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Image(systemName: isCanceled ? "xmark.square" : (isChecked ? "checkmark.square" : "square"))
                .font(Tokens.Typography.body.font)
                .foregroundStyle((isChecked || isCanceled)
                    ? Tokens.Text.secondary.color
                    : Tokens.Line.focus.color)
                .accessibilityHidden(true)
            Text(text)
                .strikethrough(isChecked || isCanceled, color: Tokens.Text.secondary.color)
                .modifier(BlockInk(color: isCanceled ? Tokens.Text.secondary.color : nil))
        }
        .accessibilityElement(children: .combine)
        // Said in words: the icon is the only other cue, and colour is never
        // allowed to be the one that carries it.
        .accessibilityValue(isCanceled ? TasksCopy.checklistCanceled : (isChecked ? TasksCopy.taskDone : TasksCopy.taskNotDone))
    }
}

struct QuoteRow: View {
    let text: AttributedString

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.Space.medium) {
            Rectangle()
                .fill(Tokens.Line.border.color)
                .frame(width: 3)
                .accessibilityHidden(true)
            Text(text)
                .foregroundStyle(Tokens.Text.secondary.color)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A callout's type: its name, symbol and hue. Desktop's
/// `CALLOUT_TYPE_VALUES` in the same order. The hues are the nearest of the
/// nine content colours to desktop's, so some types share one; the symbol
/// tells them apart, in greyscale and under a colour-blind eye too.
struct CalloutKind {
    let id: String
    let name: String
    let symbol: String
    let hue: String

    static let all: [CalloutKind] = [
        .init(id: "info", name: String(localized: "Info"), symbol: "info.circle", hue: "blue"),
        .init(id: "warning", name: String(localized: "Warning"), symbol: "exclamationmark.triangle", hue: "yellow"),
        .init(id: "error", name: String(localized: "Error"), symbol: "xmark.circle", hue: "red"),
        .init(id: "success", name: String(localized: "Success"), symbol: "checkmark.circle", hue: "green"),
        .init(
            id: "note",
            name: String(
                localized: "callout.note", defaultValue: "Note", comment: "Callout type: an informational note"
            ),
            symbol: "pencil", hue: "blue"
        ),
        .init(id: "abstract", name: String(localized: "Summary"), symbol: "doc.text", hue: "green"),
        .init(id: "todo", name: String(localized: "To-do"), symbol: "checklist", hue: "blue"),
        .init(id: "tip", name: String(localized: "Tip"), symbol: "lightbulb", hue: "brown"),
        .init(id: "important", name: String(localized: "Important"), symbol: "flag", hue: "pink"),
        .init(id: "question", name: String(localized: "Question"), symbol: "questionmark.circle", hue: "orange"),
        .init(id: "example", name: String(localized: "Example"), symbol: "list.bullet", hue: "purple"),
        .init(
            id: "quote", name: String(localized: "Quote", comment: "Callout type"), symbol: "quote.opening", hue: "gray"
        ),
        .init(id: "bug", name: String(localized: "Bug"), symbol: "ladybug", hue: "red"),
    ]

    /// A type from a newer build draws as info, as desktop does.
    static func named(_ id: String) -> CalloutKind {
        all.first { $0.id == id } ?? all[0]
    }
}

/// A callout's chrome around its text, read-only or editable.
struct CalloutRow<Content: View>: View {
    let type: String
    @ViewBuilder let content: () -> Content

    private var kind: CalloutKind { CalloutKind.named(type) }

    private var ink: Color {
        (Tokens.Content.ink(named: kind.hue) ?? Tokens.Text.secondary).color
    }

    private var fill: Color {
        (Tokens.Content.fill(named: kind.hue) ?? Tokens.Canvas.surface).color
    }

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.Space.medium) {
            Image(systemName: kind.symbol)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(ink)
                .accessibilityLabel("\(kind.name) callout")
            content()
        }
        .padding(Tokens.Space.inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(fill)
        .overlay(alignment: .leading) {
            Rectangle().fill(ink).frame(width: 3).accessibilityHidden(true)
        }
        .clipShape(.rect(cornerRadius: Tokens.Radius.control))
    }
}

struct CodeRow: View {
    let language: String?
    let text: String
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if let language, !language.isEmpty {
                Text(language)
                    .font(Tokens.Typography.technicalCaption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
            // Horizontal scroll, not wrapping: indentation is part of code,
            // and a wrapped line loses it.
            ScrollView(.horizontal, showsIndicators: false) {
                // Coloured per language, as desktop's shiki colours it.
                Text(CodeHighlighter.attributed(text, language: language, colorScheme: colorScheme))
                    .font(Tokens.Typography.recoveryMaterial.font)
                    .textSelection(.enabled)
            }
        }
        .padding(Tokens.Space.inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.card))
    }
}

// MARK: - Editable rows

/// A list item's marker beside its editable text.
struct EditableMarkerRow<Field: View>: View {
    let marker: String
    @ViewBuilder let field: () -> Field

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Text(marker)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(minWidth: Tokens.Space.inset, alignment: .trailing)
                .accessibilityHidden(true)
            field()
        }
    }
}

/// A check item's box, tappable, beside its editable text.
struct EditableCheckRow<Field: View>: View {
    let isChecked: Bool
    var isCanceled = false
    var toggle: (() -> Void)?
    @ViewBuilder let field: () -> Field

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Button {
                toggle?()
            } label: {
                Image(systemName: isCanceled ? "xmark.square" : (isChecked ? "checkmark.square" : "square"))
                    .font(Tokens.Typography.body.font)
                    .foregroundStyle((isChecked || isCanceled) ? Tokens.Text.secondary.color : Tokens.Line.focus.color)
            }
            .buttonStyle(.plain)
            .disabled(toggle == nil)
            .accessibilityLabel(isCanceled ? TasksCopy.checklistCanceled : (isChecked ? TasksCopy.taskDone : TasksCopy.taskNotDone))
            .accessibilityHint(isCanceled ? TasksCopy.restoreChecklistHint : "")
            .accessibilityAddTraits(isChecked && !isCanceled ? [.isSelected] : [])
            field()
        }
    }
}

/// A toggle's chevron, tappable, beside its editable summary.
struct EditableToggleRow<Field: View>: View {
    let isOpen: Bool
    var toggle: (() -> Void)?
    @ViewBuilder let field: () -> Field

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Button {
                toggle?()
            } label: {
                Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .frame(minWidth: Tokens.Space.inset, alignment: .trailing)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isOpen ? String(localized: "Collapse") : String(localized: "Expand"))
            field()
        }
    }
}

/// A quote's bar beside its editable text.
struct EditableQuoteRow<Field: View>: View {
    @ViewBuilder let field: () -> Field

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.Space.medium) {
            Rectangle()
                .fill(Tokens.Line.border.color)
                .frame(width: 3)
                .accessibilityHidden(true)
            field()
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
