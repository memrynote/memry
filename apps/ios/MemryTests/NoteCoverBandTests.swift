//
//  NoteCoverBandTests.swift
//  N703, held to desktop's `packages/shared/src/cover-image.ts`.
//

import Foundation
import MemryCore
import Testing
import UIKit

@testable import Memry

struct NoteCoverBandTests {
    // MARK: reading `coverJson`

    @Test func readsDesktopsCoverShape() {
        let cover = NoteCoverValue.of(
            #"{"ref":"../attachments/n1/harbour.jpg","focus":42,"credit":"Ana","#
                + #""creditUrl":"https://unsplash.com/photos/x"}"#
        )
        #expect(cover?.kind == .image("../attachments/n1/harbour.jpg"))
        #expect(cover?.focus == 42)
        #expect(cover?.credit == "Ana")
        #expect(cover?.creditUrl == URL(string: "https://unsplash.com/photos/x"))
    }

    @Test func aWashRefReadsAsItsWash() {
        let cover = NoteCoverValue.of(#"{"ref":"wash:plum"}"#)
        #expect(cover?.kind == .wash(.plum))
        #expect(cover?.focus == NoteCoverValue.defaultFocus)
    }

    /// Desktop's value gate: `cover: Hardback` is a book's binding, not a
    /// picture, and an unknown wash is not a wash.
    @Test func proseAndUnknownWashesAreNotCovers() {
        #expect(NoteCoverValue.of(#"{"ref":"Hardback"}"#) == nil)
        #expect(NoteCoverValue.of(#"{"ref":"wash:teal"}"#) == nil)
        #expect(NoteCoverValue.of(#"{"ref":""}"#) == nil)
        #expect(NoteCoverValue.of(nil) == nil)
        #expect(NoteCoverValue.of("not json") == nil)
    }

    @Test func imageRefsFollowDesktopsExtensionList() {
        #expect(NoteCoverValue.kind(of: "a/b/Photo.JPG?x=1") == .image("a/b/Photo.JPG?x=1"))
        #expect(NoteCoverValue.kind(of: "https://example.com/page") == .image("https://example.com/page"))
        #expect(NoteCoverValue.kind(of: "attachments/n1/x.heic") == nil)
    }

    /// An older iOS build's `coverImage` held any attached picture, HEIC
    /// included; the core marks it `legacy`, and it still shows.
    @Test func aLegacyCoverImageRefIsNotHeldToTheExtensionList() {
        let cover = NoteCoverValue.of(#"{"ref":"attachments/n1/IMG_0001.heic","focus":25,"legacy":true}"#)
        #expect(cover?.kind == .image("attachments/n1/IMG_0001.heic"))
        #expect(cover?.focus == 25)
        #expect(NoteCoverValue.of(#"{"ref":"memry://cover/1","legacy":true}"#)?.kind == .image("memry://cover/1"))
        #expect(NoteCoverValue.of(#"{"ref":"","legacy":true}"#) == nil)
        #expect(NoteCoverValue.of(#"{"ref":"attachments/n1/IMG_0001.heic"}"#) == nil)
    }

    /// A credit without its link is not shown, as desktop shows neither.
    @Test func aCreditNeedsItsLink() {
        let cover = NoteCoverValue.of(#"{"ref":"wash:sage","credit":"Ana","creditUrl":"not a link"}"#)
        #expect(cover?.credit == nil)
        #expect(cover?.creditUrl == nil)
        #expect(cover?.creditLine() == nil)
    }

    @Test(arguments: [
        ("https://unsplash.com/@ana", "Photo by Ana on Unsplash"),
        ("https://images.UNSPLASH.com/photo-1", "Photo by Ana on Unsplash"),
        ("https://images%EF%BC%8Eunsplash.com./photo-1", "Photo by Ana on Unsplash"),
        ("https://commons.wikimedia.org/wiki/File:Owl.jpg", "Photo by Ana"),
        ("https://notunsplash.com/@ana", "Photo by Ana"),
        ("https://unsplash.com.example.org/@ana", "Photo by Ana"),
        ("https://unsplash.com@example.org/@ana", "Photo by Ana"),
        ("https://example.org/?ref=unsplash.com", "Photo by Ana"),
    ])
    func coverCreditNamesUnsplashOnlyForItsOwnLinks(url: String, label: String) throws {
        let cover = try #require(NoteCoverValue.of(#"{"ref":"wash:sage","credit":"Ana","creditUrl":"\#(url)"}"#))
        #expect(cover.creditLine() == label)
        #expect(cover.creditUrl?.absoluteString == url)
    }

    /// Desktop's `isUnsplashCreditUrl`: Unsplash is named only for its own
    /// host or a subdomain, matched on the parsed host.
    @Test func theCreditNamesUnsplashOnlyForAnUnsplashLink() {
        func line(_ url: String) -> String? {
            NoteCoverValue.of(#"{"ref":"wash:sage","credit":"Ana","creditUrl":"\#(url)"}"#)?.creditLine()
        }
        #expect(line("https://unsplash.com/@ana") == "Photo by Ana on Unsplash")
        #expect(line("https://images.UNSPLASH.com/photo-1") == "Photo by Ana on Unsplash")
        #expect(line("https://commons.wikimedia.org/wiki/File:Owl.jpg") == "Photo by Ana")
        #expect(line("https://notunsplash.com/@ana") == "Photo by Ana")
        #expect(line("https://unsplash.com.example.org/@ana") == "Photo by Ana")
        #expect(line("https://unsplash.com@example.org/@ana") == "Photo by Ana")
        #expect(line("https://example.org/?ref=unsplash.com") == "Photo by Ana")
        // A link with no host still credits its author, as desktop does.
        #expect(line("https:///photo-1") == "Photo by Ana")
        #expect(NoteCoverValue.of(#"{"ref":"wash:sage","credit":"Ana"}"#)?.creditLine() == nil)
    }

    /// The credit reads desktop's `cover.credit` and `cover.creditOtherSource`
    /// keys; the test bundle's table stands in for a translation.
    @Test func theCreditIsLocalizedUnderDesktopsKeys() {
        let table = Bundle(for: ScriptedAttachments.self)
        func line(_ url: String) -> String? {
            NoteCoverValue.of(#"{"ref":"wash:sage","credit":"Ana","creditUrl":"\#(url)"}"#)?.creditLine(bundle: table)
        }
        #expect(line("https://unsplash.com/@ana") == "Credit Ana (Unsplash)")
        #expect(line("https://example.org/owl") == "Credit Ana")
    }

    @Test func focusClampsAndRoundsLikeDesktop() {
        #expect(NoteCoverValue.clampFocus(-3) == 0)
        #expect(NoteCoverValue.clampFocus(140) == 100)
        #expect(NoteCoverValue.clampFocus(41.6) == 42)
        #expect(NoteCoverValue.clampFocus(.nan) == 50)
    }

    // MARK: washes

    /// The same table in the same order, so a seed picks the same wash on
    /// every device.
    @Test func washesMatchDesktopsTable() {
        #expect(NoteCoverWash.allCases.map(\.rawValue) == [
            "sage", "sand", "lilac", "clay", "ash", "fog",
            "wheat", "moss", "slate", "bark", "mist", "plum"
        ])
        #expect(NoteCoverWash.sage.stops.from == 0xDF_E7_E3)
        #expect(NoteCoverWash.plum.stops.to == 0x84_76_9A)
    }

    /// Hand-computed with desktop's `coverWashForSeed`:
    /// `hash = (hash * 31 + charCode) >>> 0`, index `hash % 12`.
    @Test func seedWashMatchesDesktopsHash() {
        #expect(NoteCoverWash.forSeed("") == .sage)
        // "a" = 97 -> 97 % 12 = 1
        #expect(NoteCoverWash.forSeed("a") == .sand)
        // "ab" = 97 * 31 + 98 = 3105 -> 3105 % 12 = 9
        #expect(NoteCoverWash.forSeed("ab") == .bark)
    }

    @Test func seedWashWrapsLikeAnUnsigned32BitInteger() {
        // Long enough to overflow; must not trap and must be stable.
        let seed = String(repeating: "f3a9c0", count: 20)
        #expect(NoteCoverWash.forSeed(seed) == NoteCoverWash.forSeed(seed))
    }

    // MARK: where the picture lives

    @Test func anAttachmentPathNamesItsOwningNote() {
        #expect(
            NoteCoverSource.of("attachments/n1/cover.jpg", noteId: "n1")
                == .attachment(owners: ["n1"], url: "cover.jpg")
        )
        // Desktop's "From note" tab references another note's file.
        #expect(
            NoteCoverSource.of("../../attachments/other/My%20photo.png", noteId: "n1")
                == .attachment(owners: ["other", "n1"], url: "My photo.png")
        )
    }

    @Test func aSharedFolderCoverFallsBackToThisNote() {
        // An imported vault's `attachments/images/` is a folder, not a note:
        // desktop uploads its file as this note's attachment (#6677).
        #expect(
            NoteCoverSource.of("attachments/images/cover.jpg", noteId: "n1")
                == .attachment(owners: ["images", "n1"], url: "cover.jpg")
        )
    }

    // MARK: binding a cover among its owners

    /// The core refuses to pick between two `cover.jpg` in the owner note, so
    /// this note's own `cover.jpg` is not drawn in their place.
    @Test func anAmbiguousOwnerStopsTheFallback() async throws {
        let mine = BlockAttachment.bound(attachment: cached(id: "mine", localPath: "a/cover.jpg"))
        let reader = ScriptedAttachments(
            blocks: [],
            bindings: [:],
            noteBindings: [
                "other": ["cover.jpg": .ambiguous(basename: "cover.jpg")],
                "n1": ["cover.jpg": mine]
            ]
        )
        let binding = try await NoteCoverSource.binding(
            owners: ["other", "n1"], url: "cover.jpg", reader: reader
        )
        #expect(binding == NoteCoverBinding(attachment: .ambiguous(basename: "cover.jpg"), provisional: false))
    }

    /// A live owner note whose refs have not synced yet keeps the cover
    /// waiting on it, not on a same-named file in this note.
    @Test func anUnsyncedOwnerNoteStopsTheFallback() async throws {
        let mine = BlockAttachment.bound(attachment: cached(id: "mine", localPath: "a/cover.jpg"))
        let reader = ScriptedAttachments(
            blocks: [],
            bindings: [:],
            noteBindings: ["n1": ["cover.jpg": mine]],
            liveNotes: ["other", "n1"]
        )
        let binding = try await NoteCoverSource.binding(
            owners: ["other", "n1"], url: "cover.jpg", reader: reader
        )
        #expect(binding == NoteCoverBinding(attachment: .unknown, provisional: false))
    }

    /// A shared folder names no note, so this note's upload of its file binds.
    @Test func aFolderOwnerFallsBackToThisNote() async throws {
        let mine = BlockAttachment.bound(attachment: cached(id: "mine", localPath: "a/cover.jpg"))
        let reader = ScriptedAttachments(
            blocks: [],
            bindings: [:],
            noteBindings: ["n1": ["cover.jpg": mine]],
            liveNotes: ["n1"]
        )
        let binding = try await NoteCoverSource.binding(
            owners: ["images", "n1"], url: "cover.jpg", reader: reader
        )
        #expect(binding == NoteCoverBinding(attachment: mine, provisional: true))
    }

    /// An owner note no pass has pulled reads like a folder, so this note's
    /// same-named file answers for now; once a pass pulls the owner, the
    /// cover re-binds to it (#6703).
    @Test func aPassThatPullsTheOwnerNoteRebindsTheCover() async throws {
        let mine = BlockAttachment.bound(attachment: cached(id: "mine", localPath: "a/cover.jpg"))
        let theirs = BlockAttachment.bound(attachment: cached(id: "theirs", localPath: "b/cover.jpg"))
        let before = ScriptedAttachments(
            blocks: [], bindings: [:], noteBindings: ["n1": ["cover.jpg": mine]], liveNotes: ["n1"]
        )
        let after = ScriptedAttachments(
            blocks: [],
            bindings: [:],
            noteBindings: ["other": ["cover.jpg": theirs], "n1": ["cover.jpg": mine]],
            liveNotes: ["other", "n1"]
        )
        let shown = try await NoteCoverSource.binding(owners: ["other", "n1"], url: "cover.jpg", reader: before)
        #expect(shown.provisional)
        #expect(await Self.reloads(.image(Self.pixel), shown, reader: before) == false)
        #expect(await Self.reloads(.image(Self.pixel), shown, reader: after))
        let rebound = try await NoteCoverSource.binding(owners: ["other", "n1"], url: "cover.jpg", reader: after)
        #expect(rebound == NoteCoverBinding(attachment: theirs, provisional: false))
    }

    /// A pass reloads a picture still waiting, never one bound for good, and
    /// a read that fails keeps the shown picture instead of "missing".
    @Test func aPassReloadsOnlyWhatItCanChange() async throws {
        let mine = BlockAttachment.bound(attachment: cached(id: "mine", localPath: "a/cover.jpg"))
        let reader = ScriptedAttachments(
            blocks: [], bindings: [:], noteBindings: ["n1": ["cover.jpg": mine]], liveNotes: ["n1"]
        )
        let shown = try await NoteCoverSource.binding(owners: ["other", "n1"], url: "cover.jpg", reader: reader)
        #expect(await Self.reloads(.waiting, nil, reader: reader))
        #expect(await Self.reloads(.unbound, nil, reader: reader))
        #expect(await Self.reloads(.image(Self.pixel), nil, reader: reader) == false)
        #expect(await Self.reloads(.missing, nil, reader: reader) == false)
        // The owner note arrived, so a read would re-bind; a failed one keeps the picture.
        let arrived = ScriptedAttachments(
            blocks: [], bindings: [:], noteBindings: ["n1": ["cover.jpg": mine]], liveNotes: ["other", "n1"]
        )
        #expect(await Self.reloads(.image(Self.pixel), shown, reader: arrived))
        let failed = await Task {
            // Cancelled, the reader's first read throws as the core's does.
            withUnsafeCurrentTask { $0?.cancel() }
            return await Self.reloads(.image(Self.pixel), shown, reader: arrived)
        }.value
        #expect(failed == false)
    }

    private static func reloads(
        _ picture: NoteCoverPicture, _ provisional: NoteCoverBinding?, reader: ScriptedAttachments
    ) async -> Bool {
        await NoteCoverSource.reloadsAfterPass(
            picture, provisional: provisional, ref: "attachments/other/cover.jpg", noteId: "n1", reader: reader
        )
    }

    /// A pass's reload whose binding read throws keeps the picture it found;
    /// a first load shows the cover as missing. A read sets the provisional
    /// binding only when it is provisional.
    @Test func aFailedReloadKeepsTheShownPicture() {
        let mine = BlockAttachment.bound(attachment: cached(id: "mine", localPath: "a/cover.jpg"))
        let held = NoteCoverBinding(attachment: mine, provisional: true)
        let shown = NoteCoverPicture.image(Self.pixel)
        #expect(Self.settles(nil, shown: shown, held: held, as: shown, held))
        #expect(Self.settles(nil, shown: nil, held: nil, as: .missing, nil))
        // An overlapping pass left `.pending`: waiting, so the next pass reloads it.
        #expect(Self.settles(nil, shown: .pending, held: nil, as: .waiting, nil))
        let settled = NoteCoverBinding(attachment: mine, provisional: false)
        let read = NoteCoverRead(picture: .waiting, binding: settled)
        #expect(Self.settles(read, shown: shown, held: held, as: .waiting, nil))
        let again = NoteCoverRead(picture: .waiting, binding: held)
        #expect(Self.settles(again, shown: shown, held: nil, as: .waiting, held))
    }

    private static func settles(
        _ read: NoteCoverRead?, shown: NoteCoverPicture?, held: NoteCoverBinding?,
        as picture: NoteCoverPicture, _ binding: NoteCoverBinding?
    ) -> Bool {
        let settled = NoteCoverRead.settle(read, shown: shown, held: held)
        return settled.0 == picture && settled.1 == binding
    }

    /// The cover's own note answers first, so nothing is provisional.
    @Test func anOwnNoteBindingIsNotProvisional() async throws {
        let mine = BlockAttachment.bound(attachment: cached(id: "mine", localPath: "a/cover.jpg"))
        let reader = ScriptedAttachments(
            blocks: [], bindings: [:], noteBindings: ["n1": ["cover.jpg": mine]], liveNotes: ["n1"]
        )
        let binding = try await NoteCoverSource.binding(owners: ["n1"], url: "cover.jpg", reader: reader)
        #expect(binding == NoteCoverBinding(attachment: mine, provisional: false))
    }

    @Test func anyOtherPathBindsAgainstThisNote() {
        #expect(
            NoteCoverSource.of("Images/photo.png", noteId: "n1")
                == .attachment(owners: ["n1"], url: "Images/photo.png")
        )
        #expect(
            NoteCoverSource.of("https://example.com/a.jpg", noteId: "n1")
                == .remote(URL(string: "https://example.com/a.jpg")!)
        )
    }

    // MARK: uploading

    @Test func theRefIsTheRootRelativeAttachmentPath() {
        #expect(NoteCoverUpload.ref(noteId: "n1", filename: "cover-x.jpg") == "attachments/n1/cover-x.jpg")
    }

    @Test func aFormatDesktopDrawsIsKeptAsIs() throws {
        let png = try #require(Self.pixel.pngData())
        let prepared = try #require(NoteCoverUpload.prepare(bytes: png, fileExtension: "PNG", stamp: "s"))
        #expect(prepared.filename == "cover-s.png")
        #expect(prepared.mimeType == "image/png")
        #expect(prepared.bytes == png)
        #expect(NoteCoverValue.kind(of: prepared.filename) != nil)
    }

    /// HEIC from the camera roll would land as a text property on desktop.
    @Test func anyOtherFormatIsReencodedAsJPEG() throws {
        let png = try #require(Self.pixel.pngData())
        let prepared = try #require(NoteCoverUpload.prepare(bytes: png, fileExtension: "heic", stamp: "s"))
        #expect(prepared.filename == "cover-s.jpg")
        #expect(prepared.mimeType == "image/jpeg")
        #expect(NoteCoverValue.kind(of: prepared.filename) != nil)
    }

    @Test func bytesThatAreNotAPictureAreRefused() {
        #expect(NoteCoverUpload.prepare(bytes: Data("hello".utf8), fileExtension: "png", stamp: "s") == nil)
    }

    private static var pixel: UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).image { context in
            UIColor.gray.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 2, height: 2))
        }
    }
}
