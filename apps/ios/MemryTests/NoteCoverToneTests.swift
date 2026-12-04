//
//  NoteCoverToneTests.swift
//  #6676: the status bar over a note's cover.
//

import SwiftUI
import Testing
import UIKit

@testable import Memry

struct NoteCoverToneTests {
    /// A picture dark on top and white below, as a night sky over snow.
    private func twoTone(size: CGSize = CGSize(width: 400, height: 300)) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor(red: 0.1, green: 0.08, blue: 0.06, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: size.width, height: size.height / 2))
        }
    }

    @Test func aDarkCoverUnderTheBarAsksForLightTextInLightMode() {
        #expect(NoteCoverTone.statusBar(luminance: 0.02, underStatusBar: true, scheme: .light) == .dark)
    }

    @Test func aLightCoverUnderTheBarAsksForDarkTextInDarkMode() {
        #expect(NoteCoverTone.statusBar(luminance: 0.8, underStatusBar: true, scheme: .dark) == .light)
    }

    @Test func aCoverScrolledAwayGivesTheBarBackToTheScheme() {
        #expect(NoteCoverTone.statusBar(luminance: 0.02, underStatusBar: false, scheme: .light) == nil)
        #expect(NoteCoverTone.statusBar(luminance: 0.8, underStatusBar: false, scheme: .dark) == nil)
    }

    @Test func noCoverOrAMatchingToneLeavesTheBarAlone() {
        #expect(NoteCoverTone.statusBar(luminance: nil, underStatusBar: true, scheme: .light) == nil)
        #expect(NoteCoverTone.statusBar(luminance: 0.8, underStatusBar: true, scheme: .light) == nil)
        #expect(NoteCoverTone.statusBar(luminance: 0.02, underStatusBar: true, scheme: .dark) == nil)
    }

    /// Light washes keep light mode's bar; slate, the one dark wash, flips it.
    @Test func washesMatchLightModeExceptSlate() {
        let band = CGSize(width: 402, height: 200)
        for wash in NoteCoverWash.allCases {
            let luminance = NoteCoverTone(wash: wash).luminance(strip: 62, scrolled: 0, band: band, focus: 0)
            let bar = NoteCoverTone.statusBar(luminance: luminance, underStatusBar: true, scheme: .light)
            #expect(bar == (wash == .slate ? .dark : nil), "\(wash)")
        }
    }

    @Test func thePictureIsReadTopFirst() throws {
        let image = twoTone()
        let tone = try #require(NoteCoverTone(image: image, size: image.size))
        #expect(tone.rows.first ?? 1 < 0.05)
        #expect(tone.rows.last ?? 0 > 0.95)
    }

    /// The strip follows the crop: at focus 0 the band shows the picture's
    /// dark top, at focus 100 its white bottom.
    @Test func theStripFollowsTheFocus() throws {
        let image = twoTone(size: CGSize(width: 400, height: 1200))
        let tone = try #require(NoteCoverTone(image: image, size: image.size))
        let band = CGSize(width: 400, height: 200)
        let top = tone.luminance(strip: 62, scrolled: 0, band: band, focus: 0)
        let bottom = tone.luminance(strip: 62, scrolled: 0, band: band, focus: 100)
        #expect(NoteCoverTone.statusBar(luminance: top, underStatusBar: true, scheme: .light) == .dark)
        #expect(NoteCoverTone.statusBar(luminance: bottom, underStatusBar: true, scheme: .dark) == .light)
    }

    /// A remote cover still downloading, or failed, shows the seed wash, so
    /// the bar reads that wash, not nothing and not the last cover's picture.
    @Test func aRemoteCoverWithoutItsRowsReadsAsTheSeedWash() throws {
        let seed = NoteCoverToneSample(tone: NoteCoverTone(wash: .forSeed("note-1")), focus: 0)
        let remote = NoteCoverPicture.remote(try #require(URL(string: "https://example.com/a.jpg")))
        let sample = NoteCoverToneSample.of(
            kind: .image("https://example.com/a.jpg"), picture: remote, pictureTone: nil, focus: 50, noteId: "note-1"
        )
        #expect(sample == seed)

        let image = twoTone()
        let read = try #require(NoteCoverTone(image: image, size: nil))
        let loaded = NoteCoverToneSample.of(
            kind: .image("https://example.com/a.jpg"), picture: remote, pictureTone: read, focus: 50, noteId: "note-1"
        )
        #expect(loaded?.tone == read)
    }

    @Test func aLocalPictureReadsAtItsFocusOnceRead() throws {
        let image = twoTone()
        let read = try #require(NoteCoverTone(image: image, size: image.size))
        let kind = NoteCoverValue.Kind.image("attachments/note-1/a.jpg")
        #expect(NoteCoverToneSample.of(
            kind: kind, picture: .image(image), pictureTone: nil, focus: 30, noteId: "note-1"
        ) == nil)
        #expect(NoteCoverToneSample.of(
            kind: kind, picture: .image(image), pictureTone: read, focus: 30, noteId: "note-1"
        ) == NoteCoverToneSample(tone: read, focus: 30))
    }

    /// Scrolled 200pt, the bar sits over the band's white lower half, not
    /// the dark top it covered at rest.
    @Test func theStripFollowsTheScroll() throws {
        let image = twoTone()
        let tone = try #require(NoteCoverTone(image: image, size: image.size))
        let band = image.size
        let rest = tone.luminance(strip: 62, scrolled: 0, band: band, focus: 0)
        let scrolled = tone.luminance(strip: 62, scrolled: 200, band: band, focus: 0)
        #expect(NoteCoverTone.statusBar(luminance: rest, underStatusBar: true, scheme: .light) == .dark)
        #expect(NoteCoverTone.statusBar(luminance: scrolled, underStatusBar: true, scheme: .dark) == .light)
    }

    /// The band's frame moves in whole rows of the tone, so a scrolled point
    /// inside a row is the same frame and changes no state.
    @Test func theBandFrameScrollsInWholeRows() {
        func frame(_ minY: CGFloat) -> NoteCoverBandFrame {
            NoteCoverBandFrame(
                frame: CGRect(x: 0, y: minY, width: 402, height: 320), statusBarHeight: 62, tracksBottom: false
            )
        }
        #expect(frame(5).scrolled == 0)
        #expect(frame(-10).scrolled == 10)
        #expect(frame(-10) == frame(-19.5))
        #expect(frame(-25).scrolled == 20)
        #expect(frame(-257).underStatusBar)
        #expect(!frame(-259).underStatusBar)
        #expect(frame(-10).bottom == nil)
        let tracked = NoteCoverBandFrame(
            frame: CGRect(x: 0, y: -10, width: 402, height: 320), statusBarHeight: 62, tracksBottom: true
        )
        #expect(tracked.bottom == 310)
    }

    /// A read that finishes after its band moved on reports nothing, so an
    /// older picture's tone never replaces a newer one's.
    @Test func aCancelledReadReportsNoTone() async {
        let image = twoTone()
        let read = Task { try await NoteCoverTone.read(image, size: image.size) }
        read.cancel()
        await #expect(throws: CancellationError.self) { try await read.value }
    }

    /// A tall remote picture reads as the centred crop the band shows: white
    /// in the middle third, not the dark top the band never shows.
    @MainActor
    @Test func aRemotePictureReadsItsVisibleCrop() throws {
        let size = CGSize(width: 400, height: 1200)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let tall = UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor(red: 0.1, green: 0.08, blue: 0.06, alpha: 1).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 400, width: 400, height: 400))
        }
        let band = CGSize(width: 400, height: 200)
        let aspect = try #require(NoteCoverTone.cropAspect(of: band))
        let crop = try #require(NoteCoverTone.visibleCrop(of: Image(uiImage: tall), aspect: aspect))
        let tone = try #require(NoteCoverTone(image: crop, size: nil))
        #expect(tone.luminance(strip: 62, scrolled: 0, band: band, focus: 0) > 0.9)
    }

    /// A column resize redraws the remote crop once per tenth of aspect, not
    /// per point, and the settled band's tenth keys the last draw.
    @Test func theRemoteCropIsKeyedOnTheBandsAspectToATenth() {
        #expect(NoteCoverTone.cropAspect(of: CGSize(width: 700, height: 150)) == 4.7)
        #expect(NoteCoverTone.cropAspect(of: CGSize(width: 703, height: 150)) == 4.7)
        #expect(NoteCoverTone.cropAspect(of: CGSize(width: 720, height: 150)) == 4.8)
        #expect(NoteCoverTone.cropAspect(of: .zero) == nil)
    }
}
