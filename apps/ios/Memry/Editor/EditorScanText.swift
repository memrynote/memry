//
//  EditorScanText.swift
//  Lens step 06 (#5979): text from Scan text or an attachment's OCR goes
//  into the body through the session's own writes, so a peer's concurrent
//  typing survives and one undo takes the whole insert back.
//

import Foundation
import MemryCore
import UIKit

/// Where scanned text goes: a block, with the selection in it and the text
/// it held when Scan text opened, or with neither for "after this block".
struct ScanTextTarget: Equatable {
    let blockId: String
    let selection: NSRange
    /// The block as this pane last wrote or drew it, which `selection`
    /// counts in. `nil` puts the text after the block.
    let text: String?

    init(blockId: String, selection: NSRange = NSRange(), text: String? = nil) {
        self.blockId = blockId
        self.selection = selection
        self.text = text
    }
}

extension EditorSession {
    /// The focused block can start the system's Scan Text: the device reads
    /// text with its camera, camera access is not off, and the caret holds
    /// no selection, the one place UIKit offers it (`CameraTextCapture`).
    var scansText: Bool {
        guard focusedBlockId != nil, !hasSelection, let field else { return false }
        return CameraTextCapture.isAvailable(for: field.textView, checker: cameraTextChecker)
    }

    /// Starts the system's Scan Text in `field` on the next turn, once a
    /// panel closed by the same tap has given the keys back. The scan's
    /// text reaches the note only through its Insert
    /// (`BlockTextView.cameraScanEnded`). A start declined, as with camera
    /// access turned off after the menu drew, takes back the line made for
    /// it.
    func startCameraScan(in field: BlockField) {
        let blockId = field.blockId
        DispatchQueue.main.async { [weak self, weak field] in
            guard let self else { return }
            guard let view = field?.textView, view.isFirstResponder,
                  CameraTextCapture.isAvailable(for: view, checker: self.cameraTextChecker)
            else {
                Log.capture.info("scan text did not start: no caret that takes it")
                return self.removeEmptyLine(self.takeScanLine(blockId))
            }
            view.captureTextFromCamera(nil)
        }
    }

    /// `field`'s typing written, then its selection and text, both after
    /// that write: the commit can draw a typed `[[link]]` as a one-character
    /// chip, which moves every offset after it.
    func scanTarget(committing field: BlockField) -> ScanTextTarget {
        let selection = field.textView.selectedRange
        let move = commit(field)
        let start = move(selection.location)
        return ScanTextTarget(
            blockId: field.blockId,
            selection: NSRange(location: start, length: max(0, move(NSMaxRange(selection)) - start)),
            text: field.base
        )
    }

    /// Scanned paragraphs into the body, one undo step for all of them.
    ///
    /// With `target`'s text: one paragraph replaces its selection, and the
    /// first of several fills it when it was empty (never a code block).
    /// Each is a `ReplaceText` from that text, so the core places the scan
    /// by the text around it, past whatever a peer or a redraw changed
    /// since. The rest, or all of them, go in as paragraphs after the
    /// block, in order. A block deleted while the scanner was open takes
    /// them at the note's end instead.
    ///
    /// `target` `nil` puts them after the caret's block, or at the end.
    /// `focusing` puts the caret after the last one. With none, the empty
    /// line made for the scan goes again (`scanLine`): a Cancel leaves the
    /// note as it was.
    func insertScannedText(_ paragraphs: [String], at target: ScanTextTarget?, focusing: Bool = true) {
        let lines = paragraphs
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        let made = takeScanLine(target?.blockId)
        guard !lines.isEmpty else { return removeEmptyLine(made) }
        // Typing before the scan is its own step: undo takes back the scan only.
        if let row = target.flatMap({ drawnRow($0.blockId) }) { commit(row) }
        if let field { commit(field) }
        let anchor = target?.blockId ?? field?.blockId
        enqueue { [weak self] in
            guard let self, let model = self.model else { return }
            let block = anchor.flatMap { id in self.blocks().first { $0.id == id } }
            var forward: [BlockEdit] = []
            var backward: [BlockEdit] = []
            var rest = lines[...]
            var caret: Int?
            if let block, let target, target.blockId == block.id, let base = target.text,
               let scan = Self.scanned(rest, into: base, at: target.selection, kind: block.kind),
               await model.commit(scan.text, for: target.blockId, base: base).landed {
                forward.append(.replaceText(blockId: target.blockId, text: scan.text, base: base))
                backward.append(.replaceText(blockId: target.blockId, text: base, base: scan.text))
                caret = scan.caret
                rest = rest.dropFirst()
            }
            var last = block?.id
            for text in rest {
                guard let newId = await model.insert("paragraph", after: last, text: text) else { break }
                forward.append(.insertBlock(kind: "paragraph", afterBlockId: last, text: text, newBlockId: newId))
                backward.append(.delete(blockId: newId))
                last = newId
            }
            if let step = forward.first, let undo = backward.first {
                self.history.record(EditorUndoStep(
                    name: String(localized: "Scan text"), backward: undo, forward: step,
                    forwardProps: Array(forward.dropFirst()), backwardAfter: Array(backward.dropFirst())
                ))
                if focusing, rest.isEmpty, let caret, let blockId = block?.id {
                    self.drawnRow(blockId)?.pendingSelection = NSRange(location: caret, length: 0)
                } else if focusing, let last {
                    self.focus(last)
                }
            }
            await self.didChange()
        }
    }

    /// A Scan Text asked of `field` ended with no preview: the camera never
    /// opened or read nothing. The empty line made for it goes again.
    /// What was typed in it lands first, so the core read sees it and the
    /// line stays (VERIFY-6134 probe U).
    func cameraRequestDropped(in field: BlockField) {
        if field.dirty { commit(field) }
        removeEmptyLine(takeScanLine(field.blockId))
    }

    /// `scanLine` when it is `blockId`. Spent either way.
    private func takeScanLine(_ blockId: String?) -> String? {
        let line = scanLine == blockId ? scanLine : nil
        scanLine = nil
        return line
    }

    /// Deletes the line while the core still holds it as an empty
    /// paragraph, as no step of the history: it was made for a scan that
    /// put nothing in it. Read from the core, not the page, so a peer's
    /// text that sync put there since stays (VERIFY-6134). Only the line
    /// goes: a journal day keeps the entry it made.
    private func removeEmptyLine(_ id: String?) {
        guard let id else { return }
        enqueue { [weak self] in
            guard let self, let model = self.model, self.drawnRow(id)?.dirty != true else { return }
            let stored: [Block]?
            do {
                stored = try await self.storedBlocks()
            } catch {
                return Log.storage.error("a scan's empty line could not be re-read; it stays")
            }
            guard let block = stored?.first(where: { $0.id == id }),
                  block.kind == "paragraph", block.inline.allSatisfy(\.text.isEmpty)
            else { return }
            await model.delete(id)
            await self.didChange()
        }
    }

    /// `base` with the scan in it and the caret after it: one paragraph
    /// over `selection`, or the first of several in an empty block. `nil`
    /// when the block takes none of it.
    private static func scanned(
        _ lines: ArraySlice<String>, into base: String, at selection: NSRange, kind: String
    ) -> (text: String, caret: Int)? {
        guard let first = lines.first else { return nil }
        let length = (first as NSString).length
        if lines.count == 1 {
            let whole = base as NSString
            let location = min(selection.location, whole.length)
            let range = NSRange(location: location, length: min(selection.length, whole.length - location))
            return (whole.replacingCharacters(in: range, with: first), location + length)
        }
        return base.isEmpty && kind != "codeBlock" ? (first, length) : nil
    }
}
