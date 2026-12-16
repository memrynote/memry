//
//  EditorMenus.swift
//  The editing affordances: insert, turn into, format, and the two
//  type-specific controls.
//
//  N502 - N508. Tokens only, logical edges only, and every control carries a
//  label rather than relying on its glyph — a VoiceOver user meets these as
//  words, and "B" read aloud is not "bold".
//

import MemryCore
import SwiftUI

/// The block types a block can be turned into, named as desktop's block menu
/// names them (`TURN_INTO_TARGETS` in `block-side-menu.tsx`).
///
/// **Not the insert list.** Desktop keeps turn-into apart from the slash
/// menu, with its own names; the insert surfaces read `BlockCatalog`.
struct InsertableBlock: Identifiable, Sendable {
    let kind: String
    let name: String
    let symbol: String
    /// A heading is one type and three menu entries.
    var level: Int?

    /// Unique per menu entry, so a `ForEach` draws each heading level's own
    /// row (#5901).
    var id: String { level.map { "\(kind)-\($0)" } ?? kind }

    static let all: [InsertableBlock] = [
        .init(
            kind: "paragraph", name: String(localized: "Text", comment: "Block type: plain paragraph"),
            symbol: "text.alignleft"
        ),
        .init(kind: "heading", name: String(localized: "Heading 1"), symbol: "textformat.size.larger", level: 1),
        .init(kind: "heading", name: String(localized: "Heading 2"), symbol: "textformat.size", level: 2),
        .init(kind: "heading", name: String(localized: "Heading 3"), symbol: "textformat.size.smaller", level: 3),
        .init(kind: "bulletListItem", name: String(localized: "Bulleted list"), symbol: "list.bullet"),
        .init(kind: "numberedListItem", name: String(localized: "Numbered list"), symbol: "list.number"),
        .init(kind: "checkListItem", name: String(localized: "Check list"), symbol: "checklist"),
        .init(kind: "toggleListItem", name: String(localized: "Toggle list"), symbol: "chevron.right.circle"),
        .init(
            kind: "quote", name: String(localized: "Quote", comment: "Block type: quotation"),
            symbol: "quote.opening"
        ),
        .init(kind: "codeBlock", name: String(localized: "Code"), symbol: "curlybraces"),
        .init(
            kind: "callout", name: String(localized: "Callout", comment: "Block type: callout box"),
            symbol: "exclamationmark.bubble"
        ),
    ]

    /// The keyboard toolbar's short name for the caret's block: `H1`, `Text`.
    static func chip(kind: String?, level: Int?) -> String {
        switch kind {
        case "heading": String(localized: "H\(level ?? 1)", comment: "Short name for a heading level, as in H1")
        case "bulletListItem": String(localized: "Bulleted", comment: "Short block type: bulleted list")
        case "numberedListItem": String(localized: "Numbered", comment: "Short block type: numbered list")
        case "checkListItem": String(localized: "To-do", comment: "Short block type: check list")
        case "toggleListItem": String(localized: "Toggle", comment: "Short block type: toggle list")
        case "quote": String(localized: "Quote", comment: "Block type: quotation")
        case "codeBlock": String(localized: "Code")
        case "callout": String(localized: "Callout", comment: "Block type: callout box")
        default: String(localized: "Text", comment: "Block type: plain paragraph")
        }
    }
}

/// Turn into, duplicate, move, colour and delete.
struct BlockActionsMenu: View {
    let turnInto: (InsertableBlock) -> Void
    let duplicate: () -> Void
    let moveUp: () -> Void
    let moveDown: () -> Void
    let setColour: (String) -> Void
    let delete: () -> Void

    var body: some View {
        Menu {
            Menu {
                ForEach(InsertableBlock.all) { block in
                    Button {
                        turnInto(block)
                    } label: {
                        Label(block.name, systemImage: block.symbol)
                    }
                }
            } label: {
                Label("Turn into", systemImage: "arrow.triangle.2.circlepath")
            }

            Menu {
                // "Default" first: getting back to no colour is the action a
                // user needs most and the one a colour grid usually hides.
                Button("Default") { setColour("default") }
                ForEach(Tokens.Content.names, id: \.self) { name in
                    Button(Tokens.colorDisplayName(name)) { setColour(name) }
                }
            } label: {
                Label("Colour", systemImage: "paintpalette")
            }

            Button {
                duplicate()
            } label: {
                Label("Duplicate", systemImage: "plus.square.on.square")
            }
            Button {
                moveUp()
            } label: {
                Label("Move up", systemImage: "arrow.up")
            }
            Button {
                moveDown()
            } label: {
                Label("Move down", systemImage: "arrow.down")
            }

            Divider()
            Button(role: .destructive) {
                delete()
            } label: {
                Label("Delete", systemImage: "trash")
            }
        } label: {
            Label("Block actions", systemImage: "ellipsis.circle")
                .labelStyle(.iconOnly)
        }
        .accessibilityLabel("Actions for this block")
    }
}

/// The five marks, plus colour and link, over the current selection.
///
/// **Every button is a word to VoiceOver.** A toolbar of glyphs reads as
/// nothing useful, and bold is the one formatting control a screen-reader
/// user is most likely to want.
struct FormattingToolbar: View {
    let apply: (String, String?) -> Void
    let remove: (String) -> Void
    /// Which marks the selection already carries, so a toggle can turn one
    /// off rather than only on.
    let active: Set<String>
    let addLink: () -> Void

    private static let marks: [(id: String, name: String, symbol: String)] = [
        ("bold", String(localized: "Bold"), "bold"),
        ("italic", String(localized: "Italic"), "italic"),
        ("underline", String(localized: "Underline"), "underline"),
        ("strike", String(localized: "Strikethrough"), "strikethrough"),
        ("code", String(localized: "Code"), "chevron.left.forwardslash.chevron.right"),
    ]

    var body: some View {
        HStack(spacing: Tokens.Space.small) {
            ForEach(Self.marks, id: \.id) { mark in
                Button {
                    if active.contains(mark.id) {
                        remove(mark.id)
                    } else {
                        apply(mark.id, nil)
                    }
                } label: {
                    Image(systemName: mark.symbol)
                }
                .accessibilityLabel(mark.name)
                // The state, not just the name: "Bold, on" is the whole
                // answer and "Bold" is half of one.
                .accessibilityAddTraits(active.contains(mark.id) ? [.isSelected] : [])
            }

            Menu {
                Button("Default") { apply("textColor", "default") }
                ForEach(Tokens.Content.names, id: \.self) { name in
                    Button(Tokens.colorDisplayName(name)) { apply("textColor", name) }
                }
            } label: {
                Image(systemName: "paintpalette")
            }
            .accessibilityLabel("Text colour")

            Button(action: addLink) {
                Image(systemName: "link")
            }
            .accessibilityLabel("Add a link")
        }
        .font(Tokens.Typography.body.font)
        .foregroundStyle(Tokens.Text.primary.color)
    }
}

/// A code block's language, and a copy action.
struct CodeBlockControls: View {
    let language: String?
    let setLanguage: (String) -> Void
    let copy: () -> Void

    /// The languages the picker offers. Not every language in the world —
    /// a long list on a phone is worse than a short one plus the ability to
    /// leave it alone.
    private static let languages = [
        "javascript", "typescript", "swift", "rust", "python", "go", "ruby",
        "java", "kotlin", "c", "cpp", "csharp", "html", "css", "json", "yaml",
        "markdown", "bash", "sql", "text",
    ]

    var body: some View {
        HStack {
            Menu {
                ForEach(Self.languages, id: \.self) { name in
                    Button(name) { setLanguage(name) }
                }
            } label: {
                Text(language ?? String(localized: "Plain text"))
                    .font(Tokens.Typography.caption.font)
            }
            .accessibilityLabel(
                language.map { String(localized: "Language: \($0)") }
                    ?? String(localized: "Language: plain text")
            )

            Spacer()

            Button(action: copy) {
                Label("Copy", systemImage: "doc.on.doc")
                    .labelStyle(.iconOnly)
                    .font(Tokens.Typography.caption.font)
            }
            .accessibilityLabel("Copy this code")
        }
        .foregroundStyle(Tokens.Text.secondary.color)
    }
}

/// A callout's type, which is what decides its colour and its icon.
struct CalloutTypeMenu: View {
    let type: String
    let setType: (String) -> Void

    var body: some View {
        Menu {
            ForEach(CalloutKind.all, id: \.id) { entry in
                Button {
                    setType(entry.id)
                } label: {
                    Label(entry.name, systemImage: entry.symbol)
                }
            }
        } label: {
            Image(systemName: CalloutKind.named(type).symbol)
        }
        .accessibilityLabel("Callout type: \(CalloutKind.named(type).name)")
    }
}

/// Undo and redo, naming what they will do.
struct EditorHistoryControls: View {
    let stack: EditorUndoStack
    let undo: () -> Void
    let redo: () -> Void

    var body: some View {
        HStack(spacing: Tokens.Space.small) {
            Button(action: undo) {
                Image(systemName: "arrow.uturn.backward")
            }
            .disabled(!stack.canUndo)
            // Named, so it says what it will undo rather than only "Undo".
            .accessibilityLabel(
                stack.undoName.map { String(localized: "Undo \($0.lowercased())") } ?? String(localized: "Undo")
            )

            Button(action: redo) {
                Image(systemName: "arrow.uturn.forward")
            }
            .disabled(!stack.canRedo)
            .accessibilityLabel(
                stack.redoName.map { String(localized: "Redo \($0.lowercased())") } ?? String(localized: "Redo")
            )
        }
    }
}
