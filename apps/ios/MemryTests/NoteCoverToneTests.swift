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
            let luminance = NoteCoverTone(wash: wash).luminance(strip: 62, band: band, focus: 0)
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
        let top = tone.luminance(strip: 62, band: band, focus: 0)
        let bottom = tone.luminance(strip: 62, band: band, focus: 100)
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
}
