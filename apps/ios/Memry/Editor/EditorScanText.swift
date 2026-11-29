//
//  EditorScanText.swift
//  Lens step 06 (#5979): text from Scan text or an attachment's OCR goes
//  into the body through the session's own writes, so a peer's concurrent
//  typing survives and one undo takes the whole insert back.
//

import Foundation
import MemryCore
import UIKit

/// A block and the selection in it when Scan text opened.
struct ScanTextTarget: Equatable {
    let blockId: String
    let selection: NSRange

    @MainActor
    init(caretOf field: BlockField) {
        self.init(blockId: field.blockId, selection: field.textView.selectedRange)
    }

    init(blockId: String, selection: NSRange) {
        self.blockId = blockId
        self.selection = selection
    }
}

extension EditorSession {
    /// Scanned paragraphs into the body.
    ///
    /// - One paragraph, with `target`'s block drawn: typed in at the caret,
    ///   through the block's commit (`ReplaceText` from its base), its own
    ///   undo step.
    /// - Otherwise: the first fills `target`'s block when that block is
    ///   drawn and empty; the rest, or all of them, go in as paragraphs after
    ///   it, in order. One undo step takes back all of it.
    ///
    /// `target` `nil` puts them after the caret's block, or at the end.
    /// `focusing` puts the caret at the end of the last one.
    func insertScannedText(_ paragraphs: [String], at target: ScanTextTarget?, focusing: Bool = true) {
        let lines = paragraphs
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard let first = lines.first else { return }
        let row = target.flatMap { target in
            drawnRow(target.blockId) ?? (field?.blockId == target.blockId ? field : nil)
        }
        if lines.count == 1, let row, let target {
            typeScanned(first, at: target.selection, in: row)
        } else {
            insertScannedBlocks(lines, after: target?.blockId ?? field?.blockId, filling: row, focusing: focusing)
        }
    }

    private func typeScanned(_ text: String, at selection: NSRange, in row: BlockField) {
        // Typing before the scan is its own step: undo takes back the scan only.
        commit(row)
        let view = row.textView
        let length = view.textStorage.length
        let location = min(selection.location, length)
        let range = NSRange(location: location, length: min(selection.length, length - location))
        view.textStorage.replaceCharacters(
            in: range, with: NSAttributedString(string: text, attributes: BlockText.baseAttributes(row.style))
        )
        let caret = NSRange(location: location + (text as NSString).length, length: 0)
        view.selectedRange = caret
        row.pendingSelection = caret
        row.dirty = true
        commit(row)
    }

    private func insertScannedBlocks(
        _ lines: [String], after anchor: String?, filling row: BlockField?, focusing: Bool
    ) {
        if let row { commit(row) }
        let fill = row.flatMap { row in
            row.textView.textStorage.length == 0 && row.block.kind != "codeBlock" ? row.blockId : nil
        }
        enqueue { [weak self] in
            guard let self, let model = self.model else { return }
            var forward: [BlockEdit] = []
            var backward: [BlockEdit] = []
            var last = anchor
            var rest = lines[...]
            if let fill, let text = rest.first {
                // From `""`, the block as this pane drew it: a peer's typing
                // since stays beside the scan.
                if await model.commit(text, for: fill, base: "").landed {
                    forward.append(.replaceText(blockId: fill, text: text, base: ""))
                    backward.append(.replaceText(blockId: fill, text: "", base: text))
                    rest = rest.dropFirst()
                }
                last = fill
            }
            for text in rest {
                guard let newId = await model.insert("paragraph", after: last, text: text) else { break }
                forward.append(.insertBlock(kind: "paragraph", afterBlockId: last, text: text, newBlockId: newId))
                backward.append(.delete(blockId: newId))
                last = newId
            }
            if let step = forward.first, let undo = backward.first {
                self.history.record(EditorUndoStep(
                    name: "Scan text", backward: undo, forward: step,
                    forwardProps: Array(forward.dropFirst()), backwardAfter: Array(backward.dropFirst())
                ))
                if focusing, let last { self.focus(last) }
            }
            await self.didChange()
        }
    }
}
