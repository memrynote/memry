//
//  NoteMetadataViews.swift
//  The metadata surfaces: cover, icon, title, tags and the property editors.
//
//  N208, N702, N703, N704, N705. Tokens only, logical edges only, and every
//  control carries a word rather than a glyph.
//

import MemryCore
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A note's cover image (N208).
///
/// **Render-only, and that is a protocol fact rather than a scope cut.**
/// `coverImage` is not a field of the note schema — the vectors use it as
/// their canonical unknown key — so this draws what another client wrote and
/// offers no way to author one. N703's write half waits on there being a
/// writer to agree with; `research.md` records why.
struct NoteCoverView: View {
    let cover: NoteCover?
    /// Resolves the cover's url to bytes on this device, by the same rule a
    /// block's url is resolved (Q4). `nil` draws nothing.
    var resolve: ((String) -> BlockAttachment)?

    @Environment(\.displayScale) private var displayScale
    @State private var loaded: (url: URL, maxPixels: Int, image: UIImage?)?

    private var maxPixels: Int {
        ImageDownsampler.pixelSize(points: Tokens.Size.reading, scale: displayScale)
    }

    var body: some View {
        if let cover, let resolve {
            switch resolve(cover.url) {
            case let .bound(attachment):
                if let path = attachment.intactPath {
                    let url = AttachmentPaths.url(for: path)
                    let image = cachedImage(for: url)
                    Group {
                        if let image {
                            Image(uiImage: image)
                                .resizable()
                                .aspectRatio(contentMode: .fill)
                                .frame(height: Tokens.Size.coverHeight)
                                // The stored offset decides what is visible when the
                                // image is taller than its frame, which is the whole
                                // point of carrying it.
                                .alignmentGuide(.top) { dimension in
                                    dimension.height * cover.offsetY
                                }
                                .clipped()
                                .accessibilityLabel("Cover image")
                        } else {
                            // Bound but still decoding or unreadable.
                            NoteCoverPlaceholder(waiting: true)
                        }
                    }
                    .task(id: CoverTaskKey(url: url, maxPixels: maxPixels)) {
                        let decoded = await ImageThumbnailCache.shared.load(url: url, maxPixelSize: maxPixels)
                        guard !Task.isCancelled else { return }
                        loaded = (url, maxPixels, decoded)
                    }
                } else {
                    // Bound but no bytes yet: the same FR-045 wait a picture
                    // block shows, not an error.
                    NoteCoverPlaceholder(waiting: true)
                }
            case .remote, .unknown, .ambiguous:
                NoteCoverPlaceholder(waiting: false)
            }
        }
    }

    private func cachedImage(for url: URL) -> UIImage? {
        if let loaded, loaded.url == url, loaded.maxPixels == maxPixels {
            return loaded.image
        }
        return ImageThumbnailCache.shared.cached(url: url, maxPixelSize: maxPixels)
    }

    private struct CoverTaskKey: Equatable {
        let url: URL
        let maxPixels: Int
    }
}

private struct NoteCoverPlaceholder: View {
    let waiting: Bool

    var body: some View {
        RoundedRectangle(cornerRadius: Tokens.Radius.control)
            .fill(Tokens.Canvas.surface.color)
            .frame(height: Tokens.Size.coverHeight)
            .overlay(
                Text(
                    waiting
                        ? String(localized: "Cover is still downloading")
                        : String(localized: "Cover is not on this device")
                )
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            )
            .accessibilityLabel(
                waiting
                    ? String(localized: "Cover image, still downloading")
                    : String(localized: "Cover image, not on this device")
            )
    }
}

/// The note's icon and title, both editable (N702).
struct NoteTitleEditor: View {
    let noteId: String
    let title: String
    let icon: String?
    var iconColor: String?
    let canEdit: Bool
    let rename: (String) -> Void
    let setIcon: (String?, String?) -> Void
    /// Return in the title moves the caret into the body, as on desktop,
    /// with the way to take the keys the title holds for it meanwhile.
    var returnToBody: ((@escaping TitleBurst.Take) -> Void)?
    /// The edit in progress as it changes, `nil` once it ends.
    var draftChanged: ((String?) -> Void)?

    @State private var draft: String = ""
    @State private var commits = DraftCommits()
    /// The Return whose keys the title holds until the body takes the caret.
    @State private var returned: LineReturn?
    @State private var pickingIcon = false
    @State private var claim = TitleFocusClaim()
    @State private var host = TitleWindow()
    @FocusState private var focused: Bool
    @Environment(NotesSplitRouter.self) private var split: NotesSplitRouter?
    @Environment(\.appLifecycle) private var appLifecycle

    private func commit() {
        guard commits.editing else { return }
        // Unchanged titles write nothing, so tapping in and out does not
        // enqueue a push. Compared with the title too, as well as in the
        // model: the model's `current` reads "Untitled note" while the page
        // reloads. Emptying a title is an edit on any end, so every end is
        // explicit.
        // A Return held after ⌘N that never reached the field is a space.
        if let text = commits.take(NewNoteSeeds.title(draft), explicit: true), text != title { rename(text) }
        // Only the title's own focus: when a tap in a block ended the edit,
        // that block is already first responder and keeps its caret.
        focused = false
    }

    /// Saves the title typed so far and keeps the edit open, with the caret
    /// (#4776): leaving the app ends no edit, and iOS may end a backgrounded
    /// app before the title's focus changes. The edit goes on from what was
    /// saved, so its end writes only what changes after this.
    private func save() {
        guard returned == nil, commits.editing else { return }
        draft = NewNoteSeeds.title(draft)
        if let text = commits.take(draft, explicit: true), text != title { rename(text) }
        commits.begin(draft)
    }

    /// The title's text view while the title is edited: the window's text
    /// view with the caret. Not gated on `focused`, which follows the caret
    /// a turn late.
    private var titleTextView: UITextView? {
        guard commits.editing else { return nil }
        return host.window.flatMap(Self.caretHolder)
    }

    /// The text view with the caret in `view`, if any.
    private static func caretHolder(in view: UIView) -> UITextView? {
        if let text = view as? UITextView, text.isFirstResponder { return text }
        // A plain loop: a lazy `compactMap(...).first` maps each level again
        // for every level above it, which hung the app on a page's deep view
        // tree.
        for subview in view.subviews {
            if let text = caretHolder(in: subview) { return text }
        }
        return nil
    }

    /// What UIKit's focus `item` is to the title.
    private func focusTarget(_ item: UIFocusItem?) -> TitleFocusTarget {
        guard let item else { return .nothing }
        if host.isTitle(item) { return .title }
        if item is UITextInput { return .text }
        if (item as? UICollectionViewCell)?.isSelected == true { return .selectedRow }
        return .other
    }

    /// The list took the caret and the claim takes it back, once the focus
    /// state has followed the loss. Never from a text view the user moved
    /// to meanwhile: then the loss ends the edit after all.
    private func retake() {
        let caret = host.window.flatMap(Self.caretHolder)
        if claim.retakes(caretInOtherText: caret.map { !host.isTitle($0) } ?? false) {
            focused = true
        } else if !focused {
            focusLost()
        }
    }

    /// The title lost the caret: the edit ends.
    private func focusLost() {
        if returned != nil {
            // The body taking the caret ends the title's focus before it
            // takes the held keys, on the same turn.
            DispatchQueue.main.async {
                keepHeld()
                commit()
            }
        } else {
            commit()
        }
    }

    /// Return: saves the title before it and keeps the caret, holding the
    /// keys typed after it for the body (`LineReturn`).
    private func returnPressed(_ burst: LineReturn) {
        guard let returnToBody else {
            draft = draft.replacingOccurrences(of: "\n", with: "")
            return commit()
        }
        host.keys.handOff()
        returned = burst
        if let text = commits.take(burst.line, explicit: true), text != title { rename(text) }
        returnToBody(takeHeld)
    }

    /// The body took the caret: the keys typed since the Return go to it.
    /// It refused the caret: they stay in the title (`TitleBurst.Take`).
    /// The keys the line put back that arrived since go to neither, and the
    /// ones still to come are the body's to drop (`LateKeys`).
    private func takeHeld(_ moved: Bool) -> TitleBurst.Taken {
        guard moved else {
            keepHeld()
            return (nil, nil)
        }
        guard let burst = returned else { return (nil, nil) }
        returned = nil
        host.body = host.window.flatMap(Self.caretHolder)
        host.handedOff = draft
        let (arrived, late) = host.keys.takeLate()
        let held = burst.held(in: draft).map { String($0.dropFirst(arrived)) }
        draft = burst.line
        return (held?.isEmpty == false ? held : nil, late)
    }

    /// The caret left the title before the body took it, or an edit reached
    /// past the Return: the keys stay in the title, as a title edit.
    private func keepHeld() {
        guard let burst = returned else { return }
        returned = nil
        commits.begin(burst.line)
        // With no pressed keys to place, joined as a held Return is anywhere
        // else (`NewNoteSeeds.title`): `milk⏎buy` stays two words.
        draft = burst.kept(in: draft, dropping: host.keys.takeLate().arrived)
            ?? NewNoteSeeds.title(draft)
    }

    /// The keys typed after ⌘N for this new note (#4787, `NewNoteSeeds`),
    /// read as it appears: its edit starts with them before its field takes
    /// the caret, so the keys typed in the field follow them. Returns
    /// whether any were held: the note is new, though its title may show
    /// them already (stored as the note was made).
    private func attachSeed() -> Bool {
        let shown = commits.editing ? draft : title
        guard let seeded = NewNoteSeeds.shared.attach(noteId, to: shown, absorb: absorbSeed) else { return false }
        if !commits.editing { commits.begin(title) }
        draft = seeded
        // Saved at once: a kill seconds after Home must find them stored.
        // A Return among them waits for the caret, which moves the rest to
        // the body (`takeSeed`).
        if !seeded.contains(where: \.isNewline) { save() }
        return true
    }

    /// The title has the caret: the keys held since it appeared join the
    /// draft, and a Return among them moves the rest to the body.
    private func takeSeed() {
        guard commits.editing, returned == nil else { return }
        let keys = NewNoteSeeds.shared.take(noteId)
        if let keys {
            draft += keys
            if let field = titleTextView, field.text != draft { field.text = draft }
        }
        // The first Return splits the draft, as `NewNoteSeeds.title` would:
        // the line before it is the title and the rest goes to the body.
        // Not measured against the title shown, which may hold the same
        // keys stored with a space (`milk buy` against `milk⏎buy` read only
        // the Return as typed, and glued `milkbuy`, VERIFY-5087).
        if draft.contains(where: \.isNewline), let burst = LineReturn(previous: "", value: draft) {
            returnPressed(burst)
        } else if keys != nil {
            // Saved at once, as in `attachSeed`.
            save()
        }
    }

    /// Keys held for this title that it never took the caret for: its edit
    /// ends with them (the page leaving, the app going to the background).
    private func absorbSeed(_ keys: String) {
        if !commits.editing {
            draft = title
            commits.begin(title)
        }
        draft += keys
        save()
    }

    private func typed(_ value: String) {
        var value = value
        if let field = titleTextView {
            host.title = field
            host.relay.watch(field)
            host.keys.locale = field.textInputMode?.primaryLanguage.map(Locale.init) ?? .current
            // SwiftUI can report the text from before a confirm's restore
            // again in the same turn: the field shows the restore.
            if let shown = host.restored, field.text == shown, value != shown { return }
            // An input method confirming its composition on Return first
            // deletes it, as Backspace does: marked text gone with no Return
            // down ends the composition.
            if field.markedTextRange != nil {
                host.composing = true
                host.keys.reset()
            } else {
                if !host.returnDown { host.composing = false }
                // The input method dropped the composition SwiftUI refused
                // to confirm (`TitleWindow.confirmed`): the confirmed text
                // goes where it was, and the caret keeps its place after it.
                // One that kept the composition as text instead, as
                // `unmarkText` does, already shows it.
                let confirmed = host.confirmed
                host.confirmed = nil
                if let confirmed, confirmed.dropped(from: value) {
                    let at = min(confirmed.location, (value as NSString).length)
                    let caret = field.selectedRange.location
                    value = (value as NSString).replacingCharacters(in: NSRange(location: at, length: 0), with: confirmed.text)
                    field.text = value
                    field.selectedRange = NSRange(location: max(caret, at) + (confirmed.text as NSString).length, length: 0)
                    host.restored = value
                }
            }
        }
        // The text view reports the text it showed at the hand-off again
        // before it shows the line: no new Return, and no edit over the
        // keys the line put back.
        if returned == nil, let shown = host.handedOff {
            if value == shown { return }
            host.handedOff = nil
        }
        if !host.composing {
            host.keys.changed(from: commits.editing || returned != nil ? draft : title, to: value)
        }
        if let burst = returned {
            draft = value
            if burst.held(in: value) == nil { keepHeld() }
            return
        }
        // The edit ended while the field kept the caret (the app resumed):
        // the keys start a new one. The field showed the stored title, and
        // must not show it again over them.
        if !commits.editing {
            guard value != title else { return }
            draft = title
            commits.begin(title)
        }
        // A vertical field takes Return as a newline rather than a submit; a
        // title is one line, so Return ends it.
        if var burst = LineReturn(previous: draft, value: value) {
            draft = value
            let newline = value.firstIndex(of: "\n").map { value.distance(from: value.startIndex, to: $0) } ?? value.count
            burst.line = host.keys.restoring(burst.line, end: newline)
            return returnPressed(burst)
        }
        draft = value
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            // No icon draws nothing, as on desktop; the page menu's
            // "Change icon" adds one.
            if let icon, !icon.isEmpty, StoredIconKind.parse(icon).isRenderable {
                Button {
                    pickingIcon = true
                } label: {
                    StoredIconView(
                        value: icon,
                        badge: true,
                        iconColor: iconColor,
                        badgeSize: 36,
                        cornerRadius: 10
                    )
                }
                .disabled(!canEdit)
                .accessibilityLabel(
                    StoredIconKind.parse(icon).accessibilityLabel.map { String(localized: "Icon, \($0)") }
                        ?? String(localized: "Icon")
                )
            }

            if canEdit {
                TextField(
                    "",
                    // The field shows the draft as typed, keys held after a
                    // Return too: showing anything else would write it over
                    // keys UIKit has and the binding has not seen yet.
                    text: Binding(
                        get: { commits.editing || returned != nil ? draft : title },
                        // A closure, not `set: typed`: Swift 6.3.3 (Xcode 26.6)
                        // crashes in IRGen on a method passed as Binding's
                        // `@isolated(any)` setter in a Release build.
                        set: { typed($0) }
                    ),
                    // Wraps rather than truncating a long title.
                    axis: .vertical
                )
                .lineLimit(1...)
                .submitLabel(.done)
                .font(Tokens.Typography.screenTitle.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .focused($focused)
                // The hand-off to the body (#4756) acts only on what arrives
                // in the keyboard's queue order: the newline a Return may
                // insert, which hands off in `typed`, and the key-up, which
                // ends the editing of every text view and then submits here,
                // in the same turn, where a text view takes the caret again.
                // A hardware Return's press arrives ahead of the keys the
                // keyboard still queues, so a key-down handler cut the title
                // short; the press only marks the Return as down.
                //
                // The line the Return ends holds every key pressed before the
                // Return went down (#4823, #4815). The keyboard can drop keys
                // it still queues as the Return goes down, so the presses,
                // heard here in press order, decide the line rather than the
                // text that arrived (`PressedKeys`): both hand-offs put back a
                // key pressed before the Return that the text skipped or
                // never got, unless an edit the presses cannot explain stopped
                // the matching, in which case the line is the text that
                // arrived.
                .onKeyPress(phases: [.down, .repeat]) { press in
                    if press.key == .return {
                        if press.phase == .down {
                            host.returnDown = true
                            host.keys.returnPressed()
                        }
                    } else if press.modifiers.isDisjoint(with: [.command, .control]) {
                        host.keys.pressed(press.characters)
                    } else {
                        host.keys.reset()
                    }
                    return .ignored
                }
                .onSubmit {
                    host.returnDown = false
                    host.confirmed = nil
                    guard host.window.flatMap(Self.caretHolder) == nil else { return }
                    if host.composing || returned != nil {
                        // An input method took the Return as its own, or the
                        // body has yet to take the keys held for it: the
                        // caret goes back to the title, and the edit goes on.
                        host.composing = false
                        host.title?.becomeFirstResponder()
                    } else if let body = host.body, body.window != nil {
                        // The newline moved the caret to the body already.
                        host.body = nil
                        body.becomeFirstResponder()
                    } else {
                        // An edit that ended under the caret (the app
                        // resumed) still moves to the body.
                        if !commits.editing {
                            draft = title
                            commits.begin(title)
                        }
                        if let text = host.title?.text { draft = text }
                        var burst = LineReturn(submitted: draft)
                        burst.line = host.keys.restoring(draft, end: draft.count)
                        returnPressed(burst)
                    }
                }
                .onChange(of: focused) { _, isFocused in
                    if isFocused {
                        // A take-back goes on with the edit it interrupted.
                        if claim.refocused() { return }
                        host.keys.reset()
                        host.handedOff = nil
                        EditorFocusMemory.shared.forget()
                        if !commits.editing, returned == nil {
                            draft = title
                            commits.begin(title)
                        }
                        if let field = titleTextView {
                            host.title = field
                            host.relay.watch(field)
                        }
                        host.composing = titleTextView?.markedTextRange != nil
                        host.confirmed = nil
                        host.body = nil
                        takeSeed()
                    } else if claim.retaking {
                        Task { retake() }
                    } else {
                        host.confirmed = nil
                        focusLost()
                    }
                }
                // A draft the user has not changed follows the saved title.
                // A page drawn again by a size-class change reads the note
                // before the title typed on the page before is saved; its
                // stale empty draft must not be written over it (#4532). An
                // input method's composition is in the draft, so a composing
                // field never follows and keeps its composition.
                .onChange(of: title) { _, new in
                    if commits.editing { draft = commits.follow(draft, stored: new) }
                }
                .onChange(of: commits.editing ? draft : nil) { _, pending in draftChanged?(pending) }
                // A note with no title (a new one) opens with the caret in
                // its title, as desktop does, and so does one whose title is
                // the keys typed after ⌘N. Not when the page is drawn
                // again under a block that had the caret (#4457), nor under
                // something presented over the window (the search palette),
                // which keeps the caret and its Escape (#4787).
                .onAppear {
                    let seeded = attachSeed()
                    let covered = (host.window ?? PresentingWindow.resolve()).map(PresentingWindow.isPresenting) == true
                    if title.isEmpty || seeded, !covered, EditorFocusMemory.shared.titleMayAutofocus(noteId) {
                        claim.start()
                        focused = true
                    } else {
                        // A claim its creator set (`NotesSplitRouter.created`)
                        // ends when the title does not take the caret.
                        split?.claimTitle(of: noteId, false)
                    }
                }
                // #4346, #4774: in the iPad split view, the notes list moves
                // the focus to the new note's selected row each time it
                // mirrors its selection (`TitleFocusClaim`), which can land
                // after the request above and after the first keys. Each such
                // move from this title is taken back, a turn after the focus
                // state follows it (`retake`). A move counts from the title by
                // UIKit's previous item, not by `focused`, which lags.
                .onReceive(NotificationCenter.default.publisher(for: UIFocusSystem.didUpdateNotification)) { note in
                    guard claim.holds, let window = host.window,
                          note.object as? UIFocusSystem === UIFocusSystem.focusSystem(for: window),
                          let context = note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext
                    else { return }
                    let move = TitleFocusMove(
                        to: focusTarget(context.nextFocusedItem), byKey: !context.focusHeading.isEmpty
                    )
                    if let previous = context.previouslyFocusedItem, host.isTitle(previous) {
                        _ = claim.takesBack(after: move)
                    } else {
                        claim.observed(move)
                    }
                }
                // Saved as the app resigns, as a body block is (#2820). Not
                // while an input method composes: Control Center resigns the
                // app too, and the draft holds the half-made text. Going to
                // the background ends the composition as it stands, as a
                // Return in the body does, and saves it. The title's own
                // window leaving counts too: an iPad window can go to the
                // background while others stay (#5820).
                .onReceive(SceneLeaving.publisher(of: { host.window?.windowScene }, center: appLifecycle)) { leave in
                    switch leave {
                    case .resign:
                        host.confirmed = nil
                        if titleTextView?.markedTextRange == nil { save() }
                    case .background:
                        if let view = titleTextView, view.markedTextRange != nil {
                            view.unmarkText()
                            typed(view.text)
                        }
                        save()
                    }
                }
                .background(TitleWindowReader(host: host))
                // The notes list moves no focus to the note's row while the
                // claim holds (`NotesListFocusHold`, #5100).
                .onChange(of: claim.holds) { _, holds in split?.claimTitle(of: noteId, holds) }
                // Leaving the page, or the page reloading under the field,
                // ends the edit without a focus change; the typed title
                // still lands (#2680).
                .onDisappear {
                    claim.end()
                    split?.claimTitle(of: noteId, false)
                    keepHeld()
                    // Keys held after ⌘N that this title never took are
                    // its edit, stored with it (#4787).
                    if let keys = NewNoteSeeds.shared.take(noteId) {
                        if !commits.editing {
                            draft = title
                            commits.begin(title)
                        }
                        draft += keys
                    }
                    NewNoteSeeds.shared.detach(noteId)
                    commit()
                    draftChanged?(nil)
                }
                .accessibilityLabel("Title")
            } else {
                Text(title)
                    .font(Tokens.Typography.screenTitle.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .sheet(isPresented: $pickingIcon) {
            EmojiPickerSheet(current: icon, currentColor: iconColor) { chosen, chosenColor in
                setIcon(chosen, chosenColor)
                pickingIcon = false
            }
        }
    }
}

/// The window a title is drawn in, read without redrawing the title.
@MainActor
private final class TitleWindow {
    weak var window: UIWindow?
    /// The title's text view, which keeps no caret once SwiftUI ends its
    /// editing.
    weak var title: UITextView?
    /// Whether an input method composes in the title: from a change with
    /// marked text until a change without while no Return is down.
    var composing = false
    /// The text an input method confirmed its composition with, and where:
    /// a replacement of the whole marked text that SwiftUI's field refused,
    /// as it refuses every edit while Return is down (#4798). The input
    /// method then drops the marked text, and the title puts this text where
    /// the marked text was.
    ///
    /// Invariant: set only by that refused replacement, and used at most
    /// once, by the change that drops the marked text in the same turn of
    /// the run loop, the turn of the Return's key event. The input method
    /// may mark its leftover first, as `n` after `かn` confirmed as `か`.
    /// The turn's end, a submit, a focus change, and the app resigning clear
    /// it, so marked text deleted with Backspace or Escape, cancelled, or
    /// ended by the caret leaving never comes back. That change inserts it
    /// only if the marked text left the title (`Confirm.dropped`), so an
    /// input method that keeps it as text with `unmarkText` shows it once.
    var confirmed: TitleDelegateRelay.Confirm?
    /// The title as the confirm's restore showed it, until the turn ends.
    var restored: String?
    /// Counts the confirms, so a turn's end clears only its own.
    private var confirms = 0
    /// Hears the title's delegate calls ahead of SwiftUI.
    let relay = TitleDelegateRelay()
    /// A Return went down in the title and its key-up has not submitted.
    var returnDown = false
    /// The keys pressed in the title that the keyboard has not inserted.
    var keys = PressedKeys()
    /// The title's text as the body took the caret after a Return, until
    /// the text view shows something else.
    var handedOff: String?
    /// The body block a Return in the title moved the caret to, until the
    /// title takes the caret again.
    weak var body: UITextView?
    /// The view drawn behind the title, with its frame.
    weak var probe: UIView?

    init() {
        relay.refusedConfirm = { [unowned self] confirm in
            confirmed = confirm
            confirms += 1
            DispatchQueue.main.async { [weak self, confirm = confirms] in
                guard let self, confirms == confirm else { return }
                confirmed = nil
                restored = nil
            }
        }
    }

    /// Whether `item` is the title's text view: the one drawn where the
    /// title is, so neither when it was first seen nor a page that drew a
    /// new one matters.
    func isTitle(_ item: UIFocusItem) -> Bool {
        guard let text = item as? UITextView, let probe, let window = probe.window, text.window === window
        else { return false }
        let center = text.convert(CGPoint(x: text.bounds.midX, y: text.bounds.midY), to: nil)
        return probe.convert(probe.bounds, to: nil).contains(center)
    }
}

/// Stands between the title's text view and SwiftUI's delegate, and passes
/// every call on, to hear the input method's confirm SwiftUI refuses
/// (`TitleWindow.confirmed`).
final class TitleDelegateRelay: NSObject, UITextViewDelegate {
    /// A replacement of the whole marked text the delegate refused.
    struct Confirm {
        /// The text the input method confirmed the marked text with.
        let text: String
        /// Where the marked text starts, in UTF-16 units.
        let location: Int
        /// The marked text.
        let marked: String
        /// The title's UTF-16 length with the marked text in it.
        let length: Int

        /// Whether `title` no longer holds the marked text: it is gone
        /// from `location`, or the title shrank by at least its length.
        func dropped(from title: String) -> Bool {
            let title = title as NSString
            let markedLength = (marked as NSString).length
            return title.length <= length - markedLength
                || location + markedLength > title.length
                || title.substring(with: NSRange(location: location, length: markedLength)) != marked
        }
    }

    /// Called with each confirm the delegate refused.
    var refusedConfirm: (Confirm) -> Void = { _ in }
    private weak var field: UITextView?
    /// SwiftUI's delegate of `field`.
    private weak var inner: (any UITextViewDelegate)?

    /// Puts the relay in front of `field`'s delegate, and gives the field
    /// it stood in front of before its own delegate back.
    func watch(_ field: UITextView) {
        guard field.delegate !== self else { return }
        if let old = self.field, old.delegate === self { old.delegate = inner }
        self.field = field
        inner = field.delegate
        field.delegate = self
    }

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || inner?.responds(to: selector) == true
    }

    override func forwardingTarget(for selector: Selector!) -> Any? { inner ?? super.forwardingTarget(for: selector) }

    func textView(_ textView: UITextView, shouldChangeTextInRanges ranges: [NSValue], replacementText text: String) -> Bool {
        let allowed = inner?.textView?(textView, shouldChangeTextInRanges: ranges, replacementText: text)
            ?? ranges.map(\.rangeValue).reduce(nil) { union, range in union.map { NSUnionRange($0, range) } ?? range }
                .flatMap { inner?.textView?(textView, shouldChangeTextIn: $0, replacementText: text) }
            ?? true
        if !allowed, ranges.count == 1, let marked = textView.markedTextRange, let markedText = textView.text(in: marked) {
            let location = textView.offset(from: textView.beginningOfDocument, to: marked.start)
            let length = textView.offset(from: marked.start, to: marked.end)
            if ranges[0].rangeValue == NSRange(location: location, length: length) {
                refusedConfirm(Confirm(text: text, location: location, marked: markedText, length: (textView.text as NSString).length))
            }
        }
        return allowed
    }
}

private struct TitleWindowReader: UIViewRepresentable {
    let host: TitleWindow

    func makeUIView(context: Context) -> Probe {
        let probe = Probe()
        probe.host = host
        host.probe = probe
        probe.isUserInteractionEnabled = false
        return probe
    }

    func updateUIView(_ probe: Probe, context: Context) {
        probe.host = host
        host.probe = probe
    }

    final class Probe: UIView {
        weak var host: TitleWindow?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            host?.window = window
        }
    }
}

/// Tags, with add and remove (N705), as desktop's coloured chips.
///
/// The field searches as it is typed, after desktop's `TagInputPopup`: with
/// focus it lists the vault's tags the note does not carry (all of them when
/// empty, the case-insensitive matches while typing) and offers to create
/// the typed text when no tag is spelled that way.
struct NoteTagEditor: View {
    let tags: [String]
    /// Every tag in the vault, most used first, for the suggestions.
    var suggestions: [String] = []
    /// A tag's chosen colour, lowercased name to palette name or `#rrggbb`.
    var colors: [String: String] = [:]
    let add: (String) -> Void
    let remove: (String) -> Void
    /// Focus the field on appear, for when it was opened from a compact `+ Tag`.
    var startsFocused = false
    /// Called when the field loses focus with nothing typed.
    var onIdle: () -> Void = {}

    @State private var draft = ""
    @FocusState private var focused: Bool

    /// Enough to choose from without burying the note under a tag cloud.
    private static let shownLimit = 24

    private var matching: [String] {
        Array(
            NoteTagSuggestions.matching(draft, all: suggestions, current: tags)
                .prefix(Self.shownLimit)
        )
    }

    private var createCandidate: String? {
        NoteTagSuggestions.createCandidate(draft, all: suggestions, current: tags)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            FlowLayout(spacing: Tokens.Space.small) {
                ForEach(tags, id: \.self) { tag in
                    // Spelled as the payload holds it: `Café` and `CAFÉ` are
                    // two rows one layer down, and only matching folds case.
                    Chip(text: tag, color: Tokens.Palette.color(colors[tag.lowercased()], tag: tag))
                        .contextMenu {
                            Button(role: .destructive) { remove(tag) } label: {
                                Label("Remove the tag \(tag)", systemImage: "xmark")
                            }
                        }
                        .accessibilityAction(named: "Remove the tag \(tag)") { remove(tag) }
                }
                TextField("Add a tag", text: $draft)
                    .font(Tokens.Typography.caption.font)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused($focused)
                    .fixedSize()
                    .onSubmit(commit)
                    .accessibilityLabel("Add a tag")
            }

            if focused, !matching.isEmpty || createCandidate != nil {
                FlowLayout(spacing: Tokens.Space.small) {
                    ForEach(matching, id: \.self) { tag in
                        Button {
                            choose(tag)
                        } label: {
                            Chip(text: tag, color: Tokens.Palette.color(colors[tag.lowercased()], tag: tag))
                                .opacity(0.7)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Add the tag \(tag)")
                    }
                    if let createCandidate {
                        Button {
                            choose(createCandidate)
                        } label: {
                            Label("Create \u{201C}\(createCandidate)\u{201D}", systemImage: "plus")
                                .font(Tokens.Typography.caption.font.weight(.medium))
                                .foregroundStyle(Tokens.Text.secondary.color)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Create the tag \(createCandidate)")
                    }
                }
            }
        }
        .onAppear { if startsFocused { focused = true } }
        // A typed tag lands when the field is left, as on Return: the rail
        // can close, or the page change, before Return is pressed.
        .onChange(of: focused) { _, isFocused in
            guard !isFocused else { return }
            if draft.isEmpty { onIdle() } else { commit() }
        }
        .onDisappear(perform: commit)
    }

    private func choose(_ tag: String) {
        add(tag)
        draft = ""
    }

    private func commit() {
        guard let target = NoteTagSuggestions.commitTarget(draft, all: suggestions) else { return }
        choose(target)
    }
}

/// A coloured chip: the hue's readable label (`Tokens.Palette.label(on:)`),
/// the hue at the contract's alpha as the fill (`TAG_CHIP_FILL_ALPHA`).
struct Chip: View {
    let text: String
    let color: Color
    var symbol: String?

    var body: some View {
        HStack(spacing: Tokens.Space.tight) {
            if let symbol {
                Text(symbol).accessibilityHidden(true)
            }
            Text(text)
        }
        .font(Tokens.Typography.caption.font.weight(.medium))
        .foregroundStyle(Tokens.Palette.label(on: color))
        .padding(.horizontal, Tokens.Space.small)
        .padding(.vertical, 2)
        .background(color.opacity(Tokens.Palette.chipFillAlpha), in: .rect(cornerRadius: Tokens.Radius.control))
    }
}

/// Lines of chips that wrap, which `HStack` cannot do.
struct FlowLayout: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(proposal.width ?? .infinity, subviews)
        let height = rows.last.map { $0.y + $0.height } ?? 0
        let width = rows.map(\.width).max() ?? 0
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for row in arrange(bounds.width, subviews) {
            var x = bounds.minX
            for index in row.items {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(
                    at: CGPoint(x: x, y: bounds.minY + row.y + (row.height - size.height) / 2),
                    proposal: ProposedViewSize(size)
                )
                x += size.width + spacing
            }
        }
    }

    private struct Row {
        var items: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
        var y: CGFloat = 0
    }

    private func arrange(_ maxWidth: CGFloat, _ subviews: Subviews) -> [Row] {
        var rows: [Row] = [Row()]
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            var row = rows[rows.count - 1]
            let needed = row.items.isEmpty ? size.width : row.width + spacing + size.width
            if needed > maxWidth, !row.items.isEmpty {
                let next = Row(items: [index], width: size.width, height: size.height, y: row.y + row.height + spacing)
                rows.append(next)
                continue
            }
            row.items.append(index)
            row.width = needed
            row.height = max(row.height, size.height)
            rows[rows.count - 1] = row
        }
        return rows
    }
}

/// A property's name beside its value. Every row of one list shares one name
/// width, the widest name's text with a `minimum` and at most `share` of the
/// row, so the values share an edge and no name is cut off. A name wider than
/// that, a long one or any at a large Dynamic Type size, sits above its value
/// instead of squeezing it.
struct PropertyRowLayout: Layout {
    static let minimum: CGFloat = 118
    static let share: CGFloat = 0.5

    var spacing: CGFloat
    /// The widest name's text in this row's list (`PropertyNameWidthKey`).
    var widest: CGFloat = 0

    /// The list's shared name width beside the value, or `nil` when this
    /// name, `ideal` wide, goes above it. A row offered no width keeps every
    /// name beside its value.
    static func nameWidth(ideal: CGFloat, widest: CGFloat, row: CGFloat?) -> CGFloat? {
        let shared = min(max(minimum, widest, ideal), max(minimum, (row ?? .infinity) * share))
        return ideal <= shared ? shared : nil
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let (name, value) = frames(width: proposal.width, subviews)
        let union = name.union(value)
        return CGSize(width: proposal.width ?? union.width, height: union.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (name, value) = frames(width: bounds.width, subviews)
        for (subview, frame) in zip(subviews, [name, value]) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), anchor: .topLeading,
                proposal: ProposedViewSize(frame.size)
            )
        }
    }

    /// Where the name and the value go in a row `width` wide, from its
    /// leading edge: side by side and centred on each other, or stacked.
    private func frames(width: CGFloat?, _ subviews: Subviews) -> (CGRect, CGRect) {
        guard subviews.count == 2 else { return (.zero, .zero) }
        let ideal = subviews[0].sizeThatFits(.unspecified).width
        if let nameWidth = Self.nameWidth(ideal: ideal, widest: widest, row: width) {
            let name = subviews[0].sizeThatFits(ProposedViewSize(width: nameWidth, height: nil))
            let valueWidth = width.map { max(0, $0 - nameWidth - spacing) }
            let value = subviews[1].sizeThatFits(ProposedViewSize(width: valueWidth, height: nil))
            let height = max(name.height, value.height)
            return (
                CGRect(x: 0, y: (height - name.height) / 2, width: nameWidth, height: name.height),
                CGRect(
                    x: nameWidth + spacing, y: (height - value.height) / 2,
                    width: valueWidth ?? value.width, height: value.height
                )
            )
        }
        // Stacked only when a width was offered: `nameWidth` keeps an
        // unbounded row side by side.
        let width = width ?? ideal
        let name = subviews[0].sizeThatFits(ProposedViewSize(width: width, height: nil))
        let value = subviews[1].sizeThatFits(ProposedViewSize(width: width, height: nil))
        return (
            CGRect(x: 0, y: 0, width: width, height: name.height),
            CGRect(x: 0, y: name.height + Tokens.Space.tight, width: width, height: value.height)
        )
    }
}

/// The widest property name's text below a list, which the list hands back
/// to its rows as `widestPropertyName` (`sharesPropertyNameWidth`).
struct PropertyNameWidthKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

extension EnvironmentValues {
    @Entry var widestPropertyName: CGFloat = 0
    /// Where a page's title and first line hear the app resign active and
    /// enter the background: the page's `NoteEditorViewModel.notifications`.
    @Entry var appLifecycle: NotificationCenter = .default
}

private struct SharedPropertyNameWidth: ViewModifier {
    @State private var widest: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .environment(\.widestPropertyName, widest)
            .onPreferenceChange(PropertyNameWidthKey.self) { widest = $0 }
            // One list's names do not widen another's.
            .transformPreference(PropertyNameWidthKey.self) { $0 = 0 }
    }
}

extension View {
    /// Gives every property row inside one name width, the widest name's.
    func sharesPropertyNameWidth() -> some View {
        modifier(SharedPropertyNameWidth())
    }
}

/// One property, edited against its type (N704), laid out as desktop lays it
/// out: a type glyph and the name in a label column, the value beside it —
/// plain text for text, numbers and dates, coloured chips for choices,
/// relations and projects.
///
/// **A property with no declared type still edits**, as the type its value
/// implies or as text: one written before its definition arrived is legal
/// (§13.7.1) and is exactly the case that would otherwise be unreachable.
/// Renaming and clearing are in the row's context menu, where desktop keeps
/// them; tapping the name renames too, as desktop's name field does.
struct NotePropertyEditor: View {
    let property: NoteProperty
    /// The type this session chose for it, for a value that cannot say so
    /// itself: a new url is `""`, a relation emptied of notes is `[]`.
    var kindHint: NotePropertyKind?
    let commit: (String) -> Void
    let clear: () -> Void
    var rename: ((String) -> Void)?
    /// Writes a relation's whole list of `memry://` URIs.
    var setRelations: (([String]) -> Void)?
    /// The notes a relation may point at.
    var relationCandidates: [NoteSummary] = []
    /// A note's title and icon by id, for a relation's value.
    var noteTitle: (String) -> String? = { _ in nil }
    var noteIcon: (String) -> String? = { _ in nil }
    /// Every project in the vault, archived ones included so a chip naming
    /// one still draws in its colour; only live ones are offered.
    var projects: [ProjectItem] = []
    /// Picks or unpicks a project by name; `nil` leaves the value read-only.
    var toggleProject: ((String) -> Void)?
    var removeProject: ((String) -> Void)?
    /// A property just added: its field takes the caret as the row first
    /// shows, as desktop's `autoFocus` does, and calls `tookCaret`.
    var takesCaret = false
    var tookCaret: () -> Void = {}

    @State private var draft: String = ""
    @State private var loaded = false
    @State private var commits = DraftCommits()
    @FocusState private var valueFocused: Bool
    @State private var renaming = false
    @State private var nameDraft = ""
    @State private var pickingDate = false
    @State private var pickingRelation = false
    /// The type glyph's lane, grown with the name's text size. A minimum, so
    /// a glyph wider than the lane at a large size pushes the name over.
    @ScaledMetric(relativeTo: .subheadline) private var glyphLane = Tokens.Space.inset
    @Environment(\.widestPropertyName) private var widestName

    private var kind: NotePropertyKind? { NotePropertyKind.of(property) ?? kindHint }

    private static var empty: String { String(localized: "Empty", comment: "A property with no value") }

    private var options: [String] { NotePropertyOptions.values(of: property.optionsJson) }
    private var optionColors: [String: String] { NotePropertyOptions.colors(of: property.optionsJson) }

    var body: some View {
        PropertyRowLayout(spacing: Tokens.Space.medium, widest: widestName) {
            nameLabel
                .background {
                    GeometryReader { proxy in
                        Color.clear.preference(key: PropertyNameWidthKey.self, value: proxy.size.width)
                    }
                }

            editor
                .font(Tokens.Typography.supporting.font)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contextMenu {
            if rename != nil {
                Button {
                    startRenaming()
                } label: {
                    Label("Rename \(property.name)", systemImage: "pencil")
                }
            }
            Button(role: .destructive, action: clearValue) {
                Label("Clear \(property.name)", systemImage: "xmark.circle")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: "Clear \(property.name)", clearValue)
        .onAppear {
            guard !loaded else { return }
            draft = NotePropertyJSON.decode(property)
            loaded = true
            if takesCaret {
                valueFocused = true
                tookCaret()
            }
        }
        // A write from elsewhere (a Clear, the other copy of this row, sync)
        // shows here unless the field holds a value typed in it.
        .onChange(of: property.valueJson) {
            draft = commits.follow(draft, stored: NotePropertyJSON.decode(property))
        }
        // A typed value lands when the field is left or the row goes, as on
        // Return: the rail can close, or the page change, before Return.
        .onChange(of: valueFocused) { _, isFocused in
            if isFocused { commits.begin(draft) } else { submit(explicit: false) }
        }
        .onDisappear { submit(explicit: false) }
        .alert("Rename property", isPresented: $renaming) {
            TextField("Property name", text: $nameDraft)
                .textInputAutocapitalization(.never)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { rename?(nameDraft) }
        }
        .sheet(isPresented: $pickingDate) {
            NotePropertyDateSheet(
                name: property.name,
                selected: NotePropertyDate.parse(draft),
                choose: { day in
                    draft = NotePropertyDate.encode(day: day)
                    commit(draft)
                    pickingDate = false
                },
                clear: {
                    clearValue()
                    pickingDate = false
                }
            )
        }
        .sheet(isPresented: $pickingRelation) {
            NoteRelationPicker(
                notes: relationCandidates,
                excluding: Set(relationURIs.map(NoteRelationValue.id(of:)))
            ) { note in
                let next = relationURIs + [NoteRelationValue.uri(noteId: note.id)]
                draft = next.joined(separator: ", ")
                setRelations?(next)
                pickingRelation = false
            }
        }
    }

    @ViewBuilder
    private var nameLabel: some View {
        let label = HStack(spacing: Tokens.Space.small) {
            // One lane for every glyph, so the names share an edge.
            Image(systemName: kind?.symbol ?? NotePropertyKind.text.symbol)
                .frame(minWidth: glyphLane, alignment: .center)
            Text(property.name)
        }
        .font(Tokens.Typography.supporting.font)
        .foregroundStyle(Tokens.Text.secondary.color)

        if rename != nil {
            Button(action: startRenaming) { label.contentShape(.rect) }
                .buttonStyle(.plain)
                .accessibilityLabel(property.name)
                .accessibilityHint("Renames this property")
        } else {
            label.accessibilityHidden(true)
        }
    }

    /// Return is `explicit`: it ends the edit before the field loses focus,
    /// so the blur that follows finds no edit and leaves the draft alone.
    private func submit(explicit: Bool) {
        guard commits.editing else { return }
        if let value = commits.take(draft, explicit: explicit) {
            commit(value)
        } else {
            draft = NotePropertyJSON.decode(property)
        }
    }

    private func returned() {
        submit(explicit: true)
        valueFocused = false
    }

    /// The draft empties with the value (#4616), so a Return or a blur after
    /// it cannot write the old value back.
    private func clearValue() {
        draft = ""
        commits.rebase(draft)
        clear()
    }

    private func startRenaming() {
        nameDraft = property.name
        renaming = true
    }

    private var listed: [String] {
        draft.split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    @ViewBuilder
    private var editor: some View {
        switch kind {
        case .checkbox:
            Button {
                draft = draft == "true" ? "false" : "true"
                commit(draft)
            } label: {
                Image(systemName: draft == "true" ? "checkmark.square.fill" : "square")
                    .foregroundStyle(draft == "true" ? Tokens.Tint.base.color : Tokens.Text.tertiary.color)
            }
            .accessibilityLabel(property.name)
            .accessibilityValue(draft == "true" ? String(localized: "On") : String(localized: "Off"))

        case .date:
            // Plain text like every other scalar value, as desktop's
            // `DateEditor` trigger is; the compact `DatePicker` drew a large
            // capsule that outweighed the rest of the table.
            Button {
                pickingDate = true
            } label: {
                if let shown = NotePropertyDate.display(draft) {
                    Text(shown).foregroundStyle(Tokens.Text.primary.color)
                } else {
                    Text(draft.isEmpty ? Self.empty : draft)
                        .foregroundStyle(Tokens.Text.tertiary.color)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(property.name)
            .accessibilityValue(NotePropertyDate.display(draft) ?? Self.empty)

        case .status where !options.isEmpty, .select where !options.isEmpty:
            Menu {
                ForEach(options, id: \.self) { option in
                    Button(option) {
                        draft = option
                        commit(option)
                    }
                }
            } label: {
                chip(draft.isEmpty ? Self.empty : draft)
            }
            .accessibilityLabel(property.name)
            .accessibilityValue(draft)

        case .multiselect where !options.isEmpty:
            Menu {
                ForEach(options, id: \.self) { option in
                    Button {
                        var chosen = listed
                        if let at = chosen.firstIndex(of: option) {
                            chosen.remove(at: at)
                        } else {
                            chosen.append(option)
                        }
                        draft = chosen.joined(separator: ", ")
                        commit(draft)
                    } label: {
                        Label(option, systemImage: listed.contains(option) ? "checkmark" : "")
                    }
                }
            } label: {
                FlowLayout(spacing: Tokens.Space.tight) {
                    ForEach(listed.isEmpty ? [Self.empty] : listed, id: \.self) { chip($0) }
                }
            }
            .accessibilityLabel(property.name)
            .accessibilityValue(draft)

        case .relation:
            // Note titles, not `memry://note/<id>`: the URI is the stored
            // form and reads as noise. Made by choosing a note, as desktop's
            // `RelationPicker` does, because a free-text field would let a
            // typo write a URI that points nowhere.
            FlowLayout(spacing: Tokens.Space.tight) {
                ForEach(relationURIs, id: \.self) { uri in
                    relationChip(uri)
                }
                if setRelations != nil {
                    Button {
                        pickingRelation = true
                    } label: {
                        Image(systemName: "plus")
                            .font(Tokens.Typography.caption.font.weight(.medium))
                            .foregroundStyle(Tokens.Text.tertiary.color)
                            .padding(.horizontal, Tokens.Space.tight)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Add a note to \(property.name)")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(property.name)

        case .project:
            // Picked from the vault's live projects, as desktop's
            // `ProjectEditor` does; the value is their names.
            FlowLayout(spacing: Tokens.Space.tight) {
                ForEach(projectNames, id: \.self) { name in
                    projectChip(name)
                }
                if toggleProject != nil {
                    projectMenu
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(property.name)

        case .number:
            TextField("Empty", text: $draft)
                .keyboardType(.decimalPad)
                .focused($valueFocused)
                .onSubmit(returned)
                .accessibilityLabel(property.name)

        case .url:
            TextField("Empty", text: $draft)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .foregroundStyle(Tokens.Text.tint.color)
                .focused($valueFocused)
                .onSubmit(returned)
                .accessibilityLabel(property.name)

        default:
            // text, a choice with no options, and any type this build has
            // never heard of. A comma-separated list is how an array type is
            // typed, which the model turns back into a JSON array.
            TextField("Empty", text: $draft)
                .focused($valueFocused)
                .onSubmit(returned)
                .accessibilityLabel(property.name)
        }
    }

    private func chip(_ value: String) -> Chip {
        Chip(text: value, color: Tokens.Palette.color(optionColors[value], tag: value))
    }

    private var relationURIs: [String] { listed }

    private var projectNames: [String] { NoteProjectValue.names(property.valueJson) }

    private func project(named name: String) -> ProjectItem? {
        projects.first { $0.name.caseInsensitiveCompare(name) == .orderedSame }
    }

    private var projectMenu: some View {
        let live = projects.filter { $0.archivedAt == nil }
        return Menu {
            if live.isEmpty {
                Text("No projects")
            }
            ForEach(live, id: \.id) { item in
                let picked = projectNames.contains { $0.caseInsensitiveCompare(item.name) == .orderedSame }
                Button {
                    toggleProject?(item.name)
                } label: {
                    Label(item.name, systemImage: picked ? "checkmark" : "")
                }
            }
        } label: {
            Group {
                if projectNames.isEmpty {
                    Text("No project")
                } else {
                    Image(systemName: "plus")
                        .font(Tokens.Typography.caption.font.weight(.medium))
                        .padding(.horizontal, Tokens.Space.tight)
                }
            }
            .foregroundStyle(Tokens.Text.tertiary.color)
            .contentShape(.rect)
        }
        .accessibilityLabel("Choose a project for \(property.name)")
    }

    /// One project: its colour when this vault knows it, muted when the name
    /// matches none (desktop keeps a typo visible rather than dropping it).
    private func projectChip(_ name: String) -> some View {
        let known = project(named: name)
        return HStack(spacing: Tokens.Space.tight) {
            Chip(
                text: name,
                color: known.map { Tokens.Palette.color($0.color) } ?? Tokens.Text.tertiary.color
            )
            if let removeProject {
                Button {
                    removeProject(name)
                } label: {
                    Image(systemName: "xmark")
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.tertiary.color)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(name) from \(property.name)")
            }
        }
    }

    /// One related note: its icon and title when this vault knows it, the id
    /// when it does not, and a remove control beside it (desktop's chip).
    private func relationChip(_ uri: String) -> some View {
        let id = NoteRelationValue.id(of: uri)
        let title = noteTitle(id) ?? id
        return HStack(spacing: Tokens.Space.tight) {
            Chip(text: title, color: Tokens.Tint.base.color, symbol: noteIcon(id))
            if setRelations != nil {
                Button {
                    let next = relationURIs.filter { $0 != uri }
                    draft = next.joined(separator: ", ")
                    setRelations?(next)
                } label: {
                    Image(systemName: "xmark")
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.tertiary.color)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(title) from \(property.name)")
            }
        }
    }
}

/// A date property's calendar, after desktop's `DateEditor` popover: pick a
/// day to set it, or clear it.
private struct NotePropertyDateSheet: View {
    let name: String
    let selected: Date?
    let choose: (Date) -> Void
    let clear: () -> Void

    @State private var day = Date()

    var body: some View {
        NavigationStack {
            DatePicker(name, selection: $day, displayedComponents: .date)
                .datePickerStyle(.graphical)
                .labelsHidden()
                .padding(.horizontal, Tokens.Space.inset)
                .navigationTitle(name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Clear", role: .destructive, action: clear)
                            .disabled(selected == nil)
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { choose(day) }
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .onAppear { day = selected ?? Date() }
    }
}

/// The notes a relation may point at, searched by title (desktop
/// `RelationPicker`, notes only here).
struct NoteRelationPicker: View {
    let notes: [NoteSummary]
    /// Ids already related, which desktop treats as a no-op and this leaves out.
    let excluding: Set<String>
    let choose: (NoteSummary) -> Void

    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    private var results: [NoteSummary] {
        let typed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return notes.filter { note in
            !excluding.contains(note.id)
                && (typed.isEmpty || note.title.localizedCaseInsensitiveContains(typed))
        }
    }

    var body: some View {
        NavigationStack {
            List(results, id: \.id) { note in
                Button {
                    choose(note)
                } label: {
                    HStack(spacing: Tokens.Space.small) {
                        if let emoji = note.emoji, !emoji.isEmpty {
                            StoredIconView(value: emoji).accessibilityHidden(true)
                        } else {
                            Image(systemName: "doc.text")
                                .foregroundStyle(Tokens.Text.tertiary.color)
                                .accessibilityHidden(true)
                        }
                        Text(note.title.isEmpty ? String(localized: "Untitled") : note.title)
                            .foregroundStyle(Tokens.Text.primary.color)
                            .lineLimit(1)
                    }
                }
            }
            .overlay {
                if results.isEmpty {
                    ContentUnavailableView.search(text: query)
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search notes")
            .navigationTitle("Link a note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }
}

/// A new property's name and type, after desktop's `AddPropertyPopup`: a
/// name field (blank takes the type's label) over the ten types. `project`
/// takes its reserved name and is offered once.
private struct NoteAddPropertySheet: View {
    let existing: [String]
    let add: (String, NotePropertyKind) -> Void

    @State private var name = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Property name", text: $name)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("Property name")
                }
                Section {
                    ForEach(NotePropertyKind.allCases, id: \.self) { kind in
                        let blocked = kind == .project && existing.contains(NotePropertyKind.projectName)
                        Button {
                            add(name, kind)
                        } label: {
                            Label(kind.displayLabel, systemImage: kind.symbol)
                                .foregroundStyle(
                                    blocked ? Tokens.Text.tertiary.color : Tokens.Text.primary.color
                                )
                        }
                        .disabled(blocked)
                    }
                } header: {
                    Text("Type")
                } footer: {
                    // `NewPropertyName.resolve`: the project link is keyed
                    // off the reserved name, so a typed one is not used.
                    Text("A Project property is always named \u{201C}project\u{201D}.")
                }
            }
            .navigationTitle("Add a property")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The editable metadata block: tags, then a collapsible "Properties · N"
/// section with an add row, as desktop's note header has them.
///
/// A sibling of `NoteMetaView` rather than a mode inside it. That view is the
/// read surface and says so in its own header; giving it a second, editable
/// personality would make both harder to reason about.
struct NoteMetadataEditors: View {
    let metadata: NoteMetadata
    let model: NoteMetadataViewModel
    let reload: () async -> Void
    /// A note's title by id, so a relation reads as the notes it names.
    var noteTitle: (String) -> String? = { _ in nil }
    var noteIcon: (String) -> String? = { _ in nil }
    var tagColors: [String: String] = [:]
    /// Every tag in the vault, most used first, for the tag field.
    var tagSuggestions: [String] = []
    /// The notes a relation may point at.
    var relationCandidates: [NoteSummary] = []
    /// The vault's projects, for the `project` property.
    var projects: [ProjectItem] = []
    /// Opens the names line's field; `nil` when the note already has a name.
    var addName: (() -> Void)?

    @State private var showsProperties = true
    @State private var addingProperty = false
    /// The tag field is open on a note without tags.
    @State private var editingTags = false
    /// Types chosen in this session, for values that cannot carry theirs.
    @State private var chosenKinds: [String: NotePropertyKind] = [:]
    /// The property just added, whose field takes the caret as it shows.
    /// Only on the first change to the note's metadata after the add: one
    /// that shows the property elsewhere, a tag field, ends it too, so a row
    /// shown later does not take the caret. A reload that fails drops this
    /// view with the metadata.
    @State private var added: String?
    /// The order shown while a drag is moving rows, before it is written.
    @State private var dragOrder: [String]?
    @State private var draggedName: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var names: [String] { metadata.properties.map(\.name) }

    /// The properties no tag field shows, as desktop's `buildFieldGroups`
    /// `rest`: each value is drawn once.
    private var restProperties: [NoteProperty] {
        let fields = Set(metadata.tagFields.flatMap { $0.fields.map(\.property.name) })
        return metadata.properties.filter { !fields.contains($0.name) }
    }

    private var restNames: [String] { restProperties.map(\.name) }

    private var failure: UserFacingError? {
        if case let .failed(error) = model.status { return error }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            // An empty note gets one quiet row instead of two open fields.
            if metadata.tags.isEmpty, !editingTags {
                HStack(spacing: Tokens.Space.medium) {
                    compactAddButton(
                        String(localized: "Tag", comment: "Button: add a tag to the note"),
                        accessibility: String(localized: "Add a tag")
                    ) { editingTags = true }
                    if metadata.properties.isEmpty {
                        compactAddButton(
                            String(localized: "Property", comment: "Button: add a property to the note"),
                            accessibility: String(localized: "Add a property")
                        ) {
                            addingProperty = true
                        }
                    }
                    if let addName {
                        compactAddButton(Self.nameTitle, accessibility: Self.nameAccessibility, action: addName)
                    }
                    Spacer(minLength: 0)
                }
            } else {
                tagEditor
            }

            if !metadata.tagFields.isEmpty {
                NoteTagFieldsSection(
                    groups: metadata.tagFields,
                    model: model,
                    reload: reload,
                    noteTitle: noteTitle,
                    noteIcon: noteIcon,
                    relationCandidates: relationCandidates
                )
            }

            if restProperties.isEmpty {
                if !metadata.tags.isEmpty || editingTags {
                    HStack(spacing: Tokens.Space.medium) {
                        addPropertyButton
                        if let addName {
                            compactAddButton(Self.nameTitle, accessibility: Self.nameAccessibility, action: addName)
                        }
                    }
                }
            } else {
                Button {
                    showsProperties.toggle()
                } label: {
                    HStack(spacing: Tokens.Space.small) {
                        Image(systemName: "chevron.right")
                            .rotationEffect(.degrees(showsProperties ? 90 : 0))
                            .foregroundStyle(Tokens.Tint.base.color)
                        Text("Properties · \(restProperties.count)")
                            .foregroundStyle(Tokens.Text.secondary.color)
                        Spacer()
                    }
                    .font(Tokens.Typography.caption.font.weight(.medium))
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Properties, \(restProperties.count)")
                .accessibilityValue(showsProperties ? String(localized: "Expanded") : String(localized: "Collapsed"))

                if showsProperties {
                    Divider()
                    VStack(alignment: .leading, spacing: Tokens.Space.medium) {
                        ForEach(orderedProperties, id: \.name) { property in
                            propertyRow(property)
                                .onDrag {
                                    draggedName = property.name
                                    dragOrder = restNames
                                    return NSItemProvider(object: property.name as NSString)
                                }
                                .onDrop(
                                    of: [.plainText],
                                    delegate: PropertyRowDrop(
                                        target: property.name,
                                        reduceMotion: reduceMotion,
                                        dragged: $draggedName,
                                        order: $dragOrder,
                                        commit: commitDragOrder
                                    )
                                )
                                .accessibilityActions { moveActions(property.name) }
                        }
                    }
                    .sharesPropertyNameWidth()
                    .onDrop(of: [.plainText], isTargeted: nil) { _ in
                        commitDragOrder()
                        return true
                    }
                    HStack(spacing: Tokens.Space.medium) {
                        addPropertyButton
                        if let addName {
                            compactAddButton(Self.nameTitle, accessibility: Self.nameAccessibility, action: addName)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: metadata) { added = nil }
        .sheet(isPresented: $addingProperty) {
            NoteAddPropertySheet(existing: names) { typed, kind in
                addingProperty = false
                Task {
                    if let added = await model.addProperty(named: typed, kind: kind, existing: names) {
                        chosenKinds[added] = kind
                        showsProperties = true
                        self.added = added
                    }
                    await reload()
                }
            }
        }
        .alert(
            failure?.title ?? "",
            isPresented: Binding(
                get: { failure != nil },
                set: { if !$0 { model.dismissFailure() } }
            )
        ) {
            Button("OK", role: .cancel) { model.dismissFailure() }
        } message: {
            if let guidance = failure?.guidance { Text(guidance) }
        }
    }

    private static var nameTitle: String {
        String(localized: "Name", comment: "Button: add another name for the note")
    }

    private static var nameAccessibility: String { String(localized: "Add another name") }

    private var tagEditor: some View {
        NoteTagEditor(
            tags: metadata.tags,
            suggestions: tagSuggestions,
            colors: tagColors,
            add: { tag in
                Task {
                    _ = await model.addTag(tag, to: metadata.tags)
                    await reload()
                }
            },
            remove: { tag in
                Task {
                    _ = await model.removeTag(tag, from: metadata.tags)
                    await reload()
                }
            },
            startsFocused: editingTags,
            onIdle: { editingTags = false }
        )
    }

    private func compactAddButton(
        _ title: String,
        accessibility: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Label(title, systemImage: "plus")
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(accessibility)
    }

    private var addPropertyButton: some View {
        Button {
            addingProperty = true
        } label: {
            Label("Add a property", systemImage: "plus")
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    /// The note's properties in the payload's order, or in the order a drag
    /// in progress is showing.
    private var orderedProperties: [NoteProperty] {
        guard let dragOrder else { return restProperties }
        let byName = Dictionary(restProperties.map { ($0.name, $0) }, uniquingKeysWith: { a, _ in a })
        let shown = dragOrder.compactMap { byName[$0] }
        // A property that arrived mid-drag keeps its place at the end.
        return shown + restProperties.filter { !dragOrder.contains($0.name) }
    }

    private func commitDragOrder() {
        guard let order = dragOrder else { return }
        draggedName = nil
        reorder(to: order)
    }

    private func reorder(to order: [String]) {
        let current = restNames
        Task {
            await model.reorderProperties(order, current: current)
            await reload()
            dragOrder = nil
        }
    }

    /// VoiceOver's way to reorder, since a drag is not reachable there.
    @ViewBuilder
    private func moveActions(_ name: String) -> some View {
        if let index = restNames.firstIndex(of: name) {
            if index > 0 {
                Button("Move \(name) up") {
                    var next = restNames
                    next.swapAt(index, index - 1)
                    reorder(to: next)
                }
            }
            if index < restNames.count - 1 {
                Button("Move \(name) down") {
                    var next = restNames
                    next.swapAt(index, index + 1)
                    reorder(to: next)
                }
            }
        }
    }

    private func propertyRow(_ property: NoteProperty) -> some View {
        let kind = NotePropertyKind.of(property) ?? chosenKinds[property.name]
        return NotePropertyEditor(
            property: property,
            kindHint: chosenKinds[property.name],
            commit: { input in
                Task {
                    await model.setProperty(property.name, input: input, kind: kind)
                    await reload()
                }
            },
            clear: {
                // A cleared value is `null`, which no longer says what type
                // it was; keep drawing it as that type for this session.
                if let kind { chosenKinds[property.name] = kind }
                Task {
                    await model.clearProperty(property.name)
                    await reload()
                }
            },
            rename: { typed in
                Task {
                    let renamed = await model.renameProperty(property.name, to: typed, existing: names)
                    if renamed != property.name, let kind = chosenKinds.removeValue(forKey: property.name) {
                        chosenKinds[renamed] = kind
                    }
                    await reload()
                }
            },
            setRelations: { uris in
                // An emptied relation is `[]`, which no longer says it is
                // one; keep drawing it as one for this session.
                chosenKinds[property.name] = .relation
                Task {
                    await model.setRelations(property.name, uris)
                    await reload()
                }
            },
            relationCandidates: relationCandidates,
            noteTitle: noteTitle,
            noteIcon: noteIcon,
            projects: projects,
            toggleProject: { name in
                Task {
                    await model.toggleProject(name, in: NoteProjectValue.names(property.valueJson))
                    await reload()
                }
            },
            removeProject: { name in
                Task {
                    await model.removeProject(name, from: NoteProjectValue.names(property.valueJson))
                    await reload()
                }
            },
            takesCaret: added == property.name,
            tookCaret: { added = nil }
        )
    }
}

/// Moves the dragged property row over the one under the finger, and writes
/// the order when the row is dropped (desktop `PropertyRow` drag reorder).
private struct PropertyRowDrop: DropDelegate {
    let target: String
    let reduceMotion: Bool
    @Binding var dragged: String?
    @Binding var order: [String]?
    let commit: () -> Void

    func dropEntered(info: DropInfo) {
        guard let dragged, dragged != target, var next = order,
            let from = next.firstIndex(of: dragged),
            let to = next.firstIndex(of: target)
        else { return }
        next.move(fromOffsets: IndexSet(integer: from), toOffset: to > from ? to + 1 : to)
        withAnimation(reduceMotion ? nil : .snappy) { order = next }
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .move)
    }

    func performDrop(info: DropInfo) -> Bool {
        commit()
        return true
    }
}

/// Adding, changing, repositioning and removing a note's cover (N703).
///
/// The picture itself goes up through the attachment path (N214); this writes
/// only the reference and the offset. **No other client renders a cover
/// today**, which `research.md` records: the key survives a desktop edit by
/// §13.2.1, it simply is not drawn there.
struct NoteCoverMenu: View {
    let cover: NoteCover?
    /// Uploads a picture and returns the **url to store**, or `nil` on
    /// failure. That url is the attachment's filename, because Q4 binds a
    /// block's url to an attachment by its filename's basename — storing an
    /// attachment id here would give the reader something it cannot resolve.
    let upload: (Data, String, String) async -> String?
    let setCover: (String?, Double) -> Void

    @State private var repositioning = false
    @State private var picking = false
    @State private var photo: PhotosPickerItem?
    @State private var offset: Double = 0.5

    var body: some View {
        Menu {
            Button {
                picking = true
            } label: {
                Label(
                    cover == nil ? String(localized: "Add a cover") : String(localized: "Change the cover"),
                    systemImage: "photo"
                )
            }
            if let cover {
                Button {
                    offset = cover.offsetY
                    repositioning = true
                } label: {
                    Label("Reposition", systemImage: "arrow.up.and.down")
                }
                Divider()
                Button(role: .destructive) {
                    // `nil` clears, which the core writes as an explicit null
                    // rather than removing the key.
                    setCover(nil, cover.offsetY)
                } label: {
                    Label("Remove the cover", systemImage: "trash")
                }
            }
        } label: {
            Label("Cover", systemImage: "photo.on.rectangle")
                .labelStyle(.iconOnly)
        }
        .accessibilityLabel(
            cover == nil ? String(localized: "Add a cover") : String(localized: "Change this note's cover")
        )
        .photosPicker(isPresented: $picking, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            Task {
                guard let data = try? await item.loadTransferable(type: Data.self) else {
                    photo = nil
                    return
                }
                let suffix = item.supportedContentTypes.first?
                    .preferredFilenameExtension ?? "jpg"
                let name = NoteAttachmentComposer.capturedName(extension: suffix)
                let mime = item.supportedContentTypes.first?.preferredMIMEType
                    ?? "application/octet-stream"
                if let url = await upload(data, name, mime) {
                    setCover(url, cover?.offsetY ?? 0.5)
                }
                photo = nil
            }
        }
        .sheet(isPresented: $repositioning) {
            NavigationStack {
                Form {
                    // The offset decides which part of a tall image is
                    // visible, so it is a position rather than a percentage.
                    Slider(value: $offset, in: 0...1) {
                        Text("Vertical position")
                    } minimumValueLabel: {
                        Text("Top").font(Tokens.Typography.caption.font)
                    } maximumValueLabel: {
                        Text("Bottom").font(Tokens.Typography.caption.font)
                    }
                    .accessibilityLabel("Vertical position of the cover")
                }
                .navigationTitle("Reposition")
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Cancel") { repositioning = false }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") {
                            repositioning = false
                            setCover(cover?.url, offset)
                        }
                    }
                }
            }
        }
    }
}
