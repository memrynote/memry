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
            let luminance = NoteCoverTone(wash: wash).luminance(strip: 62, band: band, imageSize: nil, focus: 0)
            let bar = NoteCoverTone.statusBar(luminance: luminance, underStatusBar: true, scheme: .light)
            #expect(bar == (wash == .slate ? .dark : nil), "\(wash)")
        }
    }

    @Test func thePictureIsReadTopFirst() throws {
        let tone = try #require(NoteCoverTone(image: twoTone()))
        #expect(tone.rows.first ?? 1 < 0.05)
        #expect(tone.rows.last ?? 0 > 0.95)
    }

    /// The strip follows the crop: at focus 0 the band shows the picture's
    /// dark top, at focus 100 its white bottom.
    @Test func theStripFollowsTheFocus() throws {
        let image = twoTone(size: CGSize(width: 400, height: 1200))
        let tone = try #require(NoteCoverTone(image: image))
        let band = CGSize(width: 400, height: 200)
        let top = tone.luminance(strip: 62, band: band, imageSize: image.size, focus: 0)
        let bottom = tone.luminance(strip: 62, band: band, imageSize: image.size, focus: 100)
        #expect(NoteCoverTone.statusBar(luminance: top, underStatusBar: true, scheme: .light) == .dark)
        #expect(NoteCoverTone.statusBar(luminance: bottom, underStatusBar: true, scheme: .dark) == .light)
    }
}
