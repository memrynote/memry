//
//  EditorFocusMemory.swift
//  #4457: the caret survives its page being drawn again.
//
//  An iPad window that crosses compact and regular width re-hosts its tab
//  content: the Notes tab swaps the split view for the phone stack, and the
//  note page is drawn again, often as a new page with a new session. The
//  focused text view leaves the window, UIKit ends its editing, and its
//  typing is committed (`textViewDidEndEditing`), but the caret was lost.
//  The block that had it and its selection are kept here for a moment, and
//  the same note's block takes them back when it is drawn into a window.
//

import Foundation
import UIKit

/// The caret of a focused block that left the window with its page.
@MainActor
final class EditorFocusMemory {
    /// One scene, one memory (`UIApplicationSupportsMultipleScenes` is false).
    static let shared = EditorFocusMemory()

    struct Caret {
        let id = UUID()
        let noteId: String
        let blockId: String
        weak var source: BlockField?
        weak var clippedPage: UIScrollView?
        let pageHeight: CGFloat?
        let selection: NSRange
        /// Every write queued before the block left, its own typing last:
        /// the page drawn again may have read the note before they landed.
        let writes: Task<Void, Never>?
        let left: Date
    }

    /// A re-hosted page draws its blocks once the note is read again. A block
    /// drawn later than this is a page the user came back to, not a re-host.
    static let lifetime: TimeInterval = 3
    /// Seam for tests.
    var now: () -> Date = Date.init
    fileprivate var caret: Caret?
    /// A note opened to scan text into (#6120): its page puts the caret at
    /// the body's end and starts the camera there, and its title does not
    /// take the caret first. Until a block takes the caret (`forget`), or
    /// the page has tried the scan (`scanTried`).
    private(set) var scanNoteId: String?

    func scanTextOnOpen(_ noteId: String) {
        scanNoteId = noteId
    }

    func scanTried(_ noteId: String) {
        if scanNoteId == noteId { scanNoteId = nil }
    }

    /// The remembered caret for `noteId`, until it expires.
    func caret(in noteId: String) -> Caret? {
        guard let caret, caret.noteId == noteId else { return nil }
        guard now().timeIntervalSince(caret.left) <= Self.lifetime else {
            self.caret = nil
            return nil
        }
        return caret
    }

    /// `caret` is still the one remembered, and has not expired.
    func holds(_ caret: Caret) -> Bool {
        self.caret(in: caret.noteId)?.id == caret.id
    }

    /// A new note's title takes the caret when it appears, unless one of the
    /// note's blocks is about to take back the caret it had, or to scan text.
    func titleMayAutofocus(_ noteId: String) -> Bool {
        caret(in: noteId) == nil && scanNoteId != noteId
    }

    /// The caret went where the user put it: nothing is restored over it,
    /// and no scan starts.
    func forget() {
        caret = nil
        scanNoteId = nil
    }
}

extension EditorSession {
    /// `field` stopped editing. A text view leaving its window resigns first,
    /// in the same turn (`didMoveToWindow`), so what it had is held only
    /// until that turn ends.
    func editingEnded(_ field: BlockField, selection: NSRange) {
        guard let noteId else { return }
        let textView = field.textView
        let page = Self.page(holding: textView)
        let clippedPage = page.flatMap { page -> UIScrollView? in
            guard let end = textView.selectedTextRange?.end else { return nil }
            let line = textView.convert(textView.caretRect(for: end), to: page)
            return line.maxY > page.bounds.maxY - page.adjustedContentInset.bottom ? page : nil
        }
        endedCaret = EditorFocusMemory.Caret(
            noteId: noteId, blockId: field.blockId, source: field,
            clippedPage: clippedPage, pageHeight: page?.bounds.height,
            selection: selection, writes: tail, left: focusMemory.now()
        )
        DispatchQueue.main.async { [weak self, weak field] in
            if let self, self.endedCaret?.source === field { self.endedCaret = nil }
        }
    }

    /// `field`'s text view moved into a window, or out of one.
    func field(_ field: BlockField, movedInto window: UIWindow?) {
        if window == nil {
            guard let endedCaret, endedCaret.source === field else { return }
            self.endedCaret = nil
            focusMemory.caret = endedCaret
        } else if pendingFocus == field.blockId,
                  returnBurst?.target == field.blockId || titleBurst?.target == field.blockId {
            pendingFocus = nil
            takeCaret(field)
        } else if let old = shortcutField, old.blockId == field.blockId,
                  pendingFocus == field.blockId
                  || (old !== field && pendingFocus == nil && (self.field == nil || self.field === old)) {
            // A row a type change redrew takes the caret as it appears, so
            // no key arrives while no text view holds it (#4704), also when
            // a re-read of the note drew it before the change asked for the
            // caret (#4756). It leaves the caret to a block waiting for it
            // (a Return's new block) or holding it. It takes the old row's
            // caret as it begins editing (`takeOver`).
            pendingFocus = nil
            takeCaret(field, atEnd: false)
        } else {
            restoreFocus(field)
        }
    }

    /// Puts the remembered caret back in `field` once the writes queued
    /// before it left have landed and the page has read them. Only the same
    /// note's same block takes it, and only while nothing else has taken the
    /// caret since: a search field opened over the page keeps it (#4426).
    private func restoreFocus(_ field: BlockField) {
        guard let noteId, let caret = focusMemory.caret(in: noteId),
              caret.blockId == field.blockId, !restoringFocus
        else { return }
        // Backspace can replace even a partially visible bullet with a
        // paragraph. Only treat a replacement as evicted if the page grew.
        let expandedPage = if let page = caret.clippedPage, let height = caret.pageHeight {
            page.bounds.height > height && page === Self.page(holding: field.textView)
        } else {
            false
        }
        let returningRow = caret.source === field || expandedPage
        restoringFocus = true
        enqueue { [weak self, weak field] in
            await caret.writes?.value
            guard let self else { return }
            if !returningRow { await self.reload() }
            self.restoringFocus = false
            guard self.focusMemory.holds(caret) else { return }
            self.focusMemory.forget()
            guard let field, field.blockId == caret.blockId, let window = field.textView.window,
                  self.focusedBlockId == nil, !window.holdsCaret
            else { return }
            let textView = field.textView
            let length = textView.textStorage.length
            // The pager can shrink before keyboardWillShow. Only reopen
            // the keyboard for a recycled row if we can first move its
            // caret inside the smaller viewport that evicted it (#7851).
            if returningRow {
                guard let height = caret.pageHeight, let page = Self.page(holding: textView),
                      page.bounds.height > height,
                      let end = textView.position(from: textView.beginningOfDocument, offset: min(NSMaxRange(caret.selection), length))
                else { return }
                let line = textView.convert(textView.caretRect(for: end), to: page)
                guard Self.keepVisible(line, in: page, above: page.bounds.minY + height) else { return }
            }
            textView.becomeFirstResponder()
            let location = min(caret.selection.location, length)
            textView.selectedRange = NSRange(location: location, length: min(caret.selection.length, length - location))
            // The page may draw the landed typing after this turn: its render
            // puts the whole selection back.
            if NSMaxRange(caret.selection) > length { field.pendingSelection = caret.selection }
        }
    }
}

private extension UIView {
    /// Some view in this view's tree is first responder.
    var holdsCaret: Bool {
        isFirstResponder || subviews.contains { $0.holdsCaret }
    }
}
