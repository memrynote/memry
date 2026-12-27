import MemryCore
import Observation
import SwiftUI
import UIKit

// MARK: - N801, find in note

/// One match: which block it is in, and where.
struct NoteMatch: Equatable, Identifiable, Sendable {
    let id: Int
    /// The index of the block in the flat list, so a caller can scroll to it.
    let blockIndex: Int
    let blockId: String?
    /// The whole line the match sits in, for the result row.
    let line: String
}

/// Searching inside one note's blocks.
///
/// **Client-side over blocks already read, not a query.** The note is on
/// screen, so its text is already here; going back to the core would be a
/// second read of something this view is holding, and it would search the
/// flattened note rather than the blocks the user can be scrolled to.
enum NoteFind {
    /// Every block whose text contains `query`, case-insensitively.
    ///
    /// Case-insensitive because a reader looking for "kitchen" means the
    /// sentence that starts one. Empty for an empty query rather than every
    /// block, which is what "no search" should look like.
    static func matches(of query: String, in blocks: [Block]) -> [NoteMatch] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return [] }

        return blocks.enumerated().compactMap { index, block in
            let line = block.inline.count == 1
                ? block.inline[0].text
                : block.inline.map(\.text).joined()
            guard line.localizedCaseInsensitiveContains(needle) else { return nil }
            return NoteMatch(
                id: index,
                blockIndex: index,
                blockId: block.id,
                line: line
            )
        }
    }
}

/// The find bar and its results.
struct NoteFindView: View {
    let blocks: [Block]
    @Binding var query: String
    /// Bumped by each ⌘F: the field takes the caret, also when find is
    /// already open. 0 leaves the caret where it is.
    var focusRequest = 0
    /// Scrolls the page to a match's block index.
    let scrollTo: (Int) -> Void

    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            TextField("Find in note", text: $query)
                .textFieldStyle(.roundedBorder)
                .font(Tokens.Typography.body.font)
                .accessibilityLabel("Find in this note")
                .focused($focused)
                .onChange(of: focusRequest, initial: true) { if focusRequest > 0 { focused = true } }

            if !query.trimmingCharacters(in: .whitespaces).isEmpty {
                let matches = NoteFind.matches(of: query, in: blocks)
                if matches.isEmpty {
                    // The truth, rather than an empty list that reads as a
                    // still-loading one.
                    Text("Nothing in this note matches.")
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                } else {
                    Text(
                        matches.count == 1
                            ? String(localized: "1 match")
                            : String(localized: "\(matches.count) matches")
                    )
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)

                    if matches.count > 4 {
                        ScrollView {
                            matchList(matches)
                        }
                        .frame(maxHeight: 200)
                        .scrollBounceBehavior(.basedOnSize)
                    } else {
                        matchList(matches)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func matchList(_ matches: [NoteMatch]) -> some View {
        LazyVStack(alignment: .leading, spacing: Tokens.Space.small) {
            ForEach(matches) { match in
                Button {
                    scrollTo(match.blockIndex)
                } label: {
                    Text(match.line)
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.primary.color)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }
}

/// The find bar pinned over a page, with its close button: the note page's
/// and the journal day's "Find".
struct NoteFindPanel: View {
    let blocks: [Block]
    @Binding var query: String
    var focusRequest = 0
    let scrollTo: (Int) -> Void
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            HStack {
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark")
                        .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                }
                .accessibilityLabel("Close find")
                .accessibilityIdentifier("find.close")
            }
            NoteFindView(blocks: blocks, query: $query, focusRequest: focusRequest, scrollTo: scrollTo)
        }
        .padding(.horizontal, Tokens.Space.screenInline)
        .padding(.bottom, Tokens.Space.small)
        .background(Tokens.Canvas.background.color)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(Tokens.Line.border.color)
                .frame(height: Tokens.Size.hairline)
        }
    }
}
