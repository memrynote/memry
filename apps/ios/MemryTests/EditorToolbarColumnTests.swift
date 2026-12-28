//
//  EditorToolbarColumnTests.swift
//  The keyboard toolbar over the page's column, and the caret's line kept
//  clear of it: a column off the strip leaves the toolbar across the strip,
//  a line the user scrolled under the keys stays there as the keys move,
//  and another app's keys reveal nothing as a block takes the caret.
//

import Foundation
import Testing
import UIKit

@testable import Memry

extension KeyWindowSuites {
    @MainActor
    @Suite("the keyboard toolbar's column", .serialized)
    struct EditorToolbarColumnTests {
        private func window() throws -> UIWindow {
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIViewController()
            window.makeKeyAndVisible()
            return window
        }

        /// The toolbar where UIKit puts it: across the window, its bottom
        /// `above` points over the window's bottom edge.
        private func host(_ strip: UIView, in window: UIWindow, above: CGFloat) {
            window.addSubview(strip)
            NSLayoutConstraint.activate([
                strip.leadingAnchor.constraint(equalTo: window.leadingAnchor),
                strip.trailingAnchor.constraint(equalTo: window.trailingAnchor),
                strip.bottomAnchor.constraint(equalTo: window.bottomAnchor, constant: -above),
            ])
            window.layoutIfNeeded()
        }

        @Test func a_column_off_the_strip_leaves_the_toolbar_across_it() throws {
            let window = try window()
            defer { window.isHidden = true }
            let (session, field) = focusedField(in: window)
            defer { withExtendedLifetime(field) {} }
            let strip = session.accessory
            host(strip, in: window, above: 0)
            let toolbar = try #require(strip.subviews.first)
            let screen = try #require(window.windowScene?.screen)
            let span = strip.convert(strip.bounds, to: screen.coordinateSpace)

            strip.keep(to: span.maxX - 200 ... span.maxX + 300)
            window.layoutIfNeeded()
            #expect(toolbar.frame.minX == strip.bounds.width - 200)
            #expect(toolbar.frame.width == 200, "the toolbar over the part of the column the strip spans")

            strip.keep(to: span.maxX + 10 ... span.maxX + 300)
            window.layoutIfNeeded()
            #expect(toolbar.frame == strip.bounds, "a column off the strip left the toolbar at \(toolbar.frame)")
        }

        /// A page around `field`, its line `y` points down, with the toolbar
        /// 300 points over the window's bottom edge and the keys under it.
        private struct Page {
            let window: UIWindow
            let session: EditorSession
            let field: BlockField
            let scroll: UIScrollView
            let screen: UIScreen
        }

        private func page(lineAt y: CGFloat) async throws -> Page {
            let window = try window()
            let (session, field) = focusedField(in: window)
            let scroll = UIScrollView(frame: window.bounds)
            scroll.contentInsetAdjustmentBehavior = .never
            scroll.alwaysBounceVertical = true
            scroll.contentSize = CGSize(width: window.bounds.width, height: window.bounds.height * 3)
            window.addSubview(scroll)
            field.textView.frame = CGRect(x: 20, y: y, width: 300, height: 40)
            scroll.addSubview(field.textView)
            host(session.accessory, in: window, above: 300)
            scroll.contentInset.bottom = 300 + session.accessory.frame.height
            #expect(field.textView.becomeFirstResponder())
            session.focusChanged(to: field)
            // The system's own keys settle first.
            try await Task.sleep(for: .seconds(1))
            return Page(window: window, session: session, field: field, scroll: scroll, screen: try #require(window.windowScene?.screen))
        }

        private func post(_ name: Notification.Name, on screen: UIScreen, local: Bool = true) {
            NotificationCenter.default.post(
                name: name, object: screen,
                userInfo: [
                    UIResponder.keyboardFrameEndUserInfoKey: CGRect(x: 0, y: screen.bounds.maxY - 300, width: screen.bounds.width, height: 300),
                    UIResponder.keyboardIsLocalUserInfoKey: local,
                ]
            )
        }

        /// The page's offset once a reveal would have run and scrolled.
        private func settledOffset(_ page: Page) async throws -> CGFloat {
            try await Task.sleep(for: .milliseconds(800))
            return page.scroll.contentOffset.y
        }

        private func close(_ page: Page) {
            page.field.textView.resignFirstResponder()
            page.window.isHidden = true
        }

        @Test(.timeLimit(.minutes(1))) func a_line_scrolled_under_the_keys_stays_there_as_they_move() async throws {
            let page = try await page(lineAt: 100)
            defer { close(page) }
            // The user drags the page down until the caret's line is under the keys.
            page.scroll.contentOffset.y = -(page.window.bounds.height - 250)
            let scrolled = page.scroll.contentOffset.y

            post(UIResponder.keyboardWillChangeFrameNotification, on: page.screen)
            post(UIResponder.keyboardDidChangeFrameNotification, on: page.screen)

            #expect(try await settledOffset(page) == scrolled, "the keys moving pulled the page back to the caret")
        }

        @Test(.timeLimit(.minutes(1)), arguments: [false, true])
        func a_lower_line_stays_visible_as_the_keyboard_opens(clipped: Bool) async throws {
            let page = try await page(lineAt: 100)
            defer { close(page) }
            page.session.accessory.removeFromSuperview()
            page.scroll.contentInset = .zero
            let row = page.field.textView
            let caret = try #require(row.selectedTextRange?.end)
            let lineBefore = row.convert(row.caretRect(for: caret), to: page.scroll)
            let target = page.scroll.bounds.maxY - (clipped ? 0 : 150)
            row.frame.origin.y += target - lineBefore.midY
            let keyboardTop = page.screen.bounds.maxY - 300

            post(UIResponder.keyboardWillShowNotification, on: page.screen)

            // The lazy stack drops offscreen rows as soon as the viewport shrinks.
            let line = row.convert(row.caretRect(for: caret), to: page.screen.coordinateSpace)
            #expect(line.maxY <= keyboardTop)
            #expect(row.isFirstResponder)
        }

        @Test(.timeLimit(.minutes(1))) func a_line_the_keys_cover_as_they_move_is_revealed() async throws {
            let page = try await page(lineAt: 100)
            defer { close(page) }
            let before = page.scroll.contentOffset.y

            post(UIResponder.keyboardWillChangeFrameNotification, on: page.screen)
            // The keys rise over the line.
            page.field.textView.frame.origin.y = page.window.bounds.height - 150
            post(UIResponder.keyboardDidChangeFrameNotification, on: page.screen)

            #expect(try await settledOffset(page) > before, "the line the keys covered stayed under them")
        }

        @Test(.timeLimit(.minutes(1))) func another_apps_keys_reveal_nothing_as_a_block_takes_the_caret() async throws {
            let page = try await page(lineAt: 100)
            defer { close(page) }
            let before = page.scroll.contentOffset.y

            // Split View: the keys on this screen are another app's.
            post(UIResponder.keyboardWillChangeFrameNotification, on: page.screen, local: false)
            page.field.textView.frame.origin.y = page.window.bounds.height - 150
            page.session.focusChanged(to: page.field)

            #expect(try await settledOffset(page) == before, "another app's keys scrolled this page")
        }

        @Test(.timeLimit(.minutes(1))) func this_apps_keys_reveal_the_line_a_block_takes_the_caret_on() async throws {
            let page = try await page(lineAt: 100)
            defer { close(page) }
            let before = page.scroll.contentOffset.y

            post(UIResponder.keyboardWillChangeFrameNotification, on: page.screen)
            page.field.textView.frame.origin.y = page.window.bounds.height - 150
            page.session.focusChanged(to: page.field)

            #expect(try await settledOffset(page) > before, "the line that took the caret stayed under the keys")
        }
    }
}
