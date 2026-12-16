//
//  SlashMenu.swift
//  The block catalog every insert surface reads: the `/` menu and the
//  keyboard toolbar's `+` grid. Desktop's slash menu rows this build can act
//  on, in desktop's order, filtered as desktop filters them.
//
//  Desktop references: `slash-menu-model.ts` (catalog order, groups and
//  scoring), `ContentArea.tsx` (the rows Memry adds), BlockNote's `en.ts`
//  dictionary and `getDefaultSlashMenuItems.ts` (titles, aliases, props).
//

import Foundation
import MemryCore
import UIKit

enum BlockCatalog {
    enum Section: CaseIterable, Sendable {
        case basic, headings, insert, media

        var title: String {
            switch self {
            case .basic: String(localized: "Basic", comment: "Block menu section: basic blocks")
            case .headings: String(localized: "Headings", comment: "Block menu section")
            case .insert: String(localized: "Insert", comment: "Block menu section: things to insert")
            case .media: String(localized: "Media", comment: "Block menu section")
            }
        }
    }

    /// `id` is desktop's row id.
    struct Row: Identifiable, Equatable, Sendable {
        enum Action: Equatable, Sendable {
            /// The block becomes (or a new block after it is) `kind`.
            case block(kind: String, level: Int?, props: [String: String])
            /// Types `[[`, which opens the wiki-link menu.
            case linkToNote
            /// Today, or desktop's reminder default, worked out when chosen.
            case date(remind: Bool)
            /// Opens a picker; the upload lands as desktop's image or file block.
            case attach(EditorAttachmentSource)
            case link(LinkBlock.Kind)
            /// A block drawn from source (`mathBlock`), made empty, with its
            /// source sheet open.
            case source(kind: String)
            /// Opens the query sheet; Done inserts a `memry-view` code block.
            case view
            /// Creates a canvas owned by the note, inserts a block naming it
            /// and opens the board: in the drawing surface when `ink`.
            case whiteboard(ink: Bool)
            /// A column list of `count` columns, each holding an empty
            /// paragraph (desktop's `insertColumnList`).
            case columns(count: Int)
            /// Desktop's `/task`: the line becomes a task, created from its
            /// text now or from the text typed on it next.
            case task
        }

        let id: String
        let title: String
        let symbol: String
        let aliases: [String]
        let section: Section
        let action: Action

        /// Writes an inline node or `[[` into the block rather than a block.
        var isInline: Bool {
            switch action {
            case .linkToNote, .date: true
            case .block, .attach, .link, .source, .columns, .view, .whiteboard, .task: false
            }
        }

        /// A row that makes a text block type changes the line it was typed
        /// on instead of adding one below it. The types are the block menu's
        /// Turn into list (`BlockActionTarget.textKinds`), and desktop's
        /// `slash-menu-convert.ts` applies the same rule. Dividers, tables,
        /// columns, media and every other block draw something of their own,
        /// so they go after the line. `/task` turns the line into a task.
        var convertsInPlace: Bool {
            if action == .task { return true }
            guard case let .block(kind, _, _) = action else { return false }
            return BlockActionTarget.textKinds.contains(kind)
        }
    }

    private static func block(
        _ id: String, _ title: String, _ symbol: String, _ aliases: [String], _ section: Section,
        kind: String, level: Int? = nil, props: [String: String] = [:]
    ) -> Row {
        Row(id: id, title: title, symbol: symbol, aliases: aliases, section: section, action: .block(kind: kind, level: level, props: props))
    }

    private static let dateAliases = ["date", "remind", "reminder", "when"]

    /// Every row, in desktop's catalog order. Rows desktop offers that this
    /// build cannot make yet (task, pdf, media, html) join here
    /// one row each as they land; emoji, templates and AI stay desktop-only.
    static let rows: [Row] = [
        block(
            "paragraph", String(localized: "Paragraph"), "text.alignleft",
            ["p", "paragraph"], .basic,
            kind: "paragraph"
        ),
        block(
            "heading", String(localized: "Heading 1"), "textformat.size.larger",
            ["h", "heading1", "h1"], .basic,
            kind: "heading", level: 1
        ),
        block(
            "heading_2", String(localized: "Heading 2"), "textformat.size",
            ["h2", "heading2", "subheading"], .basic,
            kind: "heading", level: 2
        ),
        block(
            "heading_3", String(localized: "Heading 3"), "textformat.size.smaller",
            ["h3", "heading3", "subheading"], .basic,
            kind: "heading", level: 3
        ),
        block(
            "bullet_list", String(localized: "Bullet List"), "list.bullet",
            ["ul", "li", "list", "bulletlist", "bullet list"], .basic,
            kind: "bulletListItem"
        ),
        block(
            "numbered_list", String(localized: "Numbered List"), "list.number",
            ["ol", "li", "list", "numberedlist", "numbered list"], .basic,
            kind: "numberedListItem"
        ),
        // Desktop's `/check` makes a plain checkbox; `/task` and `[] ` make a task.
        block(
            "check_list", String(localized: "Check List"), "checklist",
            ["ul", "li", "list", "checklist", "check list", "checked list", "checkbox"], .basic,
            kind: "checkListItem", props: ["plain": "true"]
        ),
        block(
            "toggle_list", String(localized: "Toggle List"), "chevron.right.circle",
            ["li", "list", "toggleList", "toggle list", "collapsable list"], .basic,
            kind: "toggleListItem"
        ),
        block(
            "quote", String(localized: "Quote", comment: "Slash menu row: a quote block (noun)"), "quote.opening",
            ["quotation", "blockquote", "bq"], .basic,
            kind: "quote"
        ),
        block(
            "callout", String(localized: "Callout"), "exclamationmark.bubble",
            ["callout", "admonition", "alert", "notice", "tip"], .basic,
            kind: "callout"
        ),
        block("code_block", String(localized: "Code Block"), "curlybraces", ["code", "pre"], .basic, kind: "codeBlock"),
        block(
            "divider", String(localized: "Divider"), "minus",
            ["divider", "hr", "line", "horizontal rule"], .basic,
            kind: "divider"
        ),
        // Desktop's `columns-slash-menu.ts`, in the place its catalog gives them.
        Row(
            id: "two_columns", title: String(localized: "Two columns"), symbol: "rectangle.split.2x1",
            aliases: ["columns", "column", "2 columns", "two columns", "side by side", "split", "layout"],
            section: .basic, action: .columns(count: 2)
        ),
        Row(
            id: "three_columns", title: String(localized: "Three columns"), symbol: "rectangle.split.3x1",
            aliases: ["columns", "column", "3 columns", "three columns", "side by side", "layout"],
            section: .basic, action: .columns(count: 3)
        ),
        block(
            "heading_4", String(localized: "Heading 4"), "textformat",
            ["h4", "heading4", "subheading4"], .headings,
            kind: "heading", level: 4
        ),
        block(
            "heading_5", String(localized: "Heading 5"), "textformat",
            ["h5", "heading5", "subheading5"], .headings,
            kind: "heading", level: 5
        ),
        block(
            "heading_6", String(localized: "Heading 6"), "textformat",
            ["h6", "heading6", "subheading6"], .headings,
            kind: "heading", level: 6
        ),
        block(
            "toggle_heading", String(localized: "Toggle Heading 1"), "chevron.right.square",
            ["h", "heading1", "h1", "collapsable"], .headings,
            kind: "heading", level: 1, props: ["isToggleable": "true"]
        ),
        block(
            "toggle_heading_2", String(localized: "Toggle Heading 2"), "chevron.right.square",
            ["h2", "heading2", "subheading", "collapsable"], .headings,
            kind: "heading", level: 2, props: ["isToggleable": "true"]
        ),
        block(
            "toggle_heading_3", String(localized: "Toggle Heading 3"), "chevron.right.square",
            ["h3", "heading3", "subheading", "collapsable"], .headings,
            kind: "heading", level: 3, props: ["isToggleable": "true"]
        ),
        // Desktop's `getTaskSlashMenuItem`. Only where tasks can be written
        // (`EditorSession.offers`).
        Row(
            id: "task", title: String(localized: "Task"), symbol: "checkmark.circle",
            aliases: ["task", "todo", "action"],
            section: .insert, action: .task
        ),
        Row(
            id: "link_to_note", title: String(localized: "Link to note"), symbol: "link",
            aliases: ["link", "wiki", "wikilink", "note", "backlink"],
            section: .insert, action: .linkToNote
        ),
        Row(
            id: "date",
            title: String(localized: "Today", comment: "Slash menu row: insert today's date"),
            symbol: "calendar",
            aliases: dateAliases,
            section: .insert, action: .date(remind: false)
        ),
        Row(
            id: "remind", title: String(localized: "Remind me"), symbol: "alarm",
            aliases: dateAliases,
            section: .insert, action: .date(remind: true)
        ),
        block(
            "table", String(localized: "Table", comment: "Slash menu row: insert a table"), "tablecells",
            ["table"], .insert,
            kind: "table"
        ),
        Row(
            id: "math", title: String(localized: "Equation"), symbol: "sum",
            aliases: ["math", "equation", "formula", "latex", "katex", "tex"],
            section: .insert, action: .source(kind: "mathBlock")
        ),
        // Desktop's `/diagram` (`@blocknote/diagram-block`'s English strings).
        Row(
            id: "diagram", title: String(localized: "Diagram"), symbol: "point.3.connected.trianglepath.dotted",
            aliases: ["mermaid", "diagram", "flowchart", "chart", "graph"],
            section: .insert, action: .source(kind: "diagram")
        ),
        // Desktop's `/whiteboard` (`getWhiteboardSlashMenuItem`).
        Row(
            id: "whiteboard", title: String(localized: "Whiteboard"), symbol: "pencil.and.scribble",
            // `draw` and `sketch` go to the Drawing row instead (#4378).
            aliases: ["whiteboard", "canvas", "excalidraw", "board"],
            section: .insert, action: .whiteboard(ink: false)
        ),
        // Mobile's own row (#4378): the same block and canvas, drawn with
        // PencilKit. Desktop opens it as a whiteboard.
        Row(
            id: "drawing", title: String(localized: "Drawing"), symbol: "applepencil.and.scribble",
            aliases: ["draw", "drawing", "sketch", "pencil", "ink", "handwriting", "whiteboard"],
            section: .insert, action: .whiteboard(ink: true)
        ),
        // Desktop's `/view` (`getViewSlashMenuItem`).
        Row(
            id: "view",
            title: String(localized: "View", comment: "Slash menu row: insert a saved view (noun)"),
            symbol: "list.bullet.rectangle",
            aliases: ["view", "query", "base", "database", "saved view", "embed view"],
            section: .insert, action: .view
        ),
        // Mobile's own rows: desktop makes these from a pasted link instead.
        Row(
            id: "bookmark", title: String(localized: "Bookmark"), symbol: "bookmark",
            aliases: ["bookmark", "link", "url", "web"],
            section: .insert, action: .link(.bookmark)
        ),
        Row(
            id: "youtube", title: String(localized: "YouTube video"), symbol: "play.rectangle",
            aliases: ["youtube", "video", "embed", "yt"],
            section: .insert, action: .link(.youtube)
        ),
        Row(
            id: "image", title: String(localized: "Image", comment: "Slash menu row: insert an image"), symbol: "photo",
            aliases: ["image", "imageUpload", "upload", "img", "picture", "media", "url", "photo"],
            section: .media, action: .attach(.photos)
        ),
        Row(
            id: "video", title: String(localized: "Video"), symbol: "film",
            aliases: ["video", "videoUpload", "upload", "mp4", "film", "media", "url"],
            section: .media, action: .attach(.videos)
        ),
        Row(
            id: "audio", title: String(localized: "Audio"), symbol: "waveform",
            aliases: ["audio", "audioUpload", "upload", "mp3", "sound", "media", "url"],
            section: .media, action: .attach(.audio)
        ),
        Row(
            id: "file",
            title: String(localized: "File", comment: "Slash menu row: attach a file (noun)"),
            symbol: "doc",
            aliases: ["file", "upload", "embed", "media", "url", "attachment"],
            section: .media, action: .attach(.files)
        ),
        // Mobile's own rows (Lens, #5979): desktop has no camera to scan with.
        Row(
            id: "scan_document", title: String(localized: "Scan document"), symbol: "doc.viewfinder",
            aliases: ["scan", "document", "pdf", "camera", "lens", "ocr"],
            section: .media, action: .attach(.scan)
        ),
        Row(
            id: "scan_text", title: String(localized: "Scan text"), symbol: "text.viewfinder",
            aliases: ["scan", "text", "ocr", "camera", "live text", "lens"],
            section: .media, action: .attach(.scanText)
        )
    ]

    /// The rows a surface offers. `attach` is false where no picker is
    /// wired, which hides the media rows rather than offering an upload that
    /// cannot happen. `scanText` is false where the system's Scan Text cannot
    /// start (`EditorSession.scansText`), which needs no picker.
    static func rows(attach: Bool, scanText: Bool) -> [Row] {
        rows.filter { row in
            guard case let .attach(source) = row.action else { return true }
            return source == .scanText ? scanText : attach
        }
    }

    /// `rows(attach:scanText:)` under their section titles, empty sections
    /// left out: the `+` grid. `inline` false drops the inline rows.
    static func sections(attach: Bool, scanText: Bool, inline: Bool) -> [(section: Section, rows: [Row])] {
        let rows = rows(attach: attach, scanText: scanText).filter { inline || !$0.isInline }
        return Section.allCases.compactMap { section in
            let inSection = rows.filter { $0.section == section }
            return inSection.isEmpty ? nil : (section, inSection)
        }
    }

    /// The date a date row inserts, and what its subtitle says, as of `now`:
    /// the `@` menu's own rows for an empty query.
    static func mention(remind: Bool, now: Date = .now, calendar: Calendar = .current) -> EditorSuggestion? {
        EditorSuggestions.mention(query: "", titles: [], now: now, calendar: calendar)
            .first { $0.id == (remind ? "remind" : "date") }
    }

    /// Desktop's `buildSlashMenuItems` without groups or recents: every match
    /// in catalog order, with the single best match lifted to the top.
    static func filter(_ items: [Row], query: String) -> [Row] {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !needle.isEmpty else { return items }
        let matches = items.compactMap { item in score(item, needle).map { (item, $0) } }
        guard let best = matches.min(by: { $0.1 < $1.1 }) else { return [] }
        guard best.0 != matches[0].0 else { return matches.map(\.0) }
        return [best.0] + matches.filter { $0.0 != best.0 }.map(\.0)
    }

    private static let wordBoundary = CharacterSet(charactersIn: " -_/(").union(.whitespaces)

    /// Title prefix, then a title word, then anywhere in the title, then an
    /// alias prefix, then anywhere in an alias (`scoreItem`).
    private static func score(_ item: Row, _ needle: String) -> Int? {
        let title = item.title.lowercased()
        if let range = title.range(of: needle) {
            if range.lowerBound == title.startIndex { return 0 }
            let before = title[title.index(before: range.lowerBound)]
            if before.unicodeScalars.allSatisfy({ wordBoundary.contains($0) }) { return 1 }
            return 2
        }
        if item.aliases.contains(where: { $0.lowercased().hasPrefix(needle) }) { return 3 }
        if item.aliases.contains(where: { $0.lowercased().contains(needle) }) { return 4 }
        return nil
    }
}

@MainActor
enum SlashMenu {
    static func suggestions(query: String, attach: Bool, scanText: Bool, now: Date = .now) -> [EditorSuggestion] {
        BlockCatalog.filter(BlockCatalog.rows(attach: attach, scanText: scanText), query: query).map { row in
            let subtitle: String? = switch row.action {
            case .linkToNote: "[["
            case .date(remind: true): BlockCatalog.mention(remind: true, now: now)?.subtitle
            default: nil
            }
            return EditorSuggestion(id: "slash:\(row.id)", title: row.title, subtitle: subtitle, symbol: row.symbol, kind: .slash(row))
        }
    }
}

extension EditorSession {
    /// The slash menu rows for `query`, empty inside a code block, where
    /// desktop opens no menu, and on a layout row, which has no text.
    func slashSuggestions(query: String) -> [EditorSuggestion] {
        guard let kind = field?.block.kind, kind != "codeBlock", !NoteColumns.isStructural(kind) else { return [] }
        return SlashMenu.suggestions(query: query, attach: attach != nil, scanText: scansText)
            .filter { suggestion in
                guard case let .slash(row) = suggestion.kind else { return true }
                return offers(row)
            }
    }

    /// The Task row needs a page that can write tasks.
    private func offers(_ row: BlockCatalog.Row) -> Bool {
        row.action != .task || convertChecklist != nil
    }

    /// The `+` grid's rows. A code block holds plain text on desktop, so
    /// there the grid offers blocks only, no inline node and no `[[`.
    var gridSections: [(section: BlockCatalog.Section, rows: [BlockCatalog.Row])] {
        BlockCatalog.sections(attach: attach != nil, scanText: scansText, inline: focusedKind != "codeBlock")
            .map { ($0.section, $0.rows.filter(offers)) }
    }

    /// Hands the caret to the first block of the column list just inserted,
    /// once `blocks` holds it. Called as the body draws.
    func resolveColumnFocus(in blocks: [Block]) {
        guard let listId = pendingColumnFocus,
              let target = NoteColumns.firstBlockId(inColumnList: listId, in: blocks)
        else { return }
        pendingColumnFocus = nil
        pendingFocus = target
    }

    /// A slash row chosen: `/query` goes, then the row acts. A row that turns
    /// the line takes the spaces before the `/` with it, as desktop does.
    func chooseSlash(_ row: BlockCatalog.Row) {
        guard let field, let trigger, case .slash = trigger else { return }
        if case let .date(remind) = row.action {
            // The date node replaces `/query` through the `@` path.
            if let mention = BlockCatalog.mention(remind: remind) { choose(mention) }
            return
        }
        let textView = field.textView
        let turnsLine = row.convertsInPlace && BlockActionTarget.textKinds.contains(field.block.kind)
        var cut = trigger.range
        if turnsLine {
            let text = textView.textStorage.string as NSString
            while cut.location > 0, let unit = Unicode.Scalar(text.character(at: cut.location - 1)),
                  CharacterSet.whitespaces.contains(unit) {
                cut = NSRange(location: cut.location - 1, length: cut.length + 1)
            }
        }
        textView.textStorage.replaceCharacters(in: cut, with: "")
        textView.selectedRange = NSRange(location: cut.location, length: 0)
        field.dirty = true
        textView.invalidateIntrinsicContentSize()
        selectionChanged(in: field)
        run(row, in: field, turnsLine: turnsLine)
    }

    /// A `+` grid row chosen: the grid closes, then the row acts at the caret
    /// as the same slash row would.
    func chooseFromGrid(_ row: BlockCatalog.Row) {
        guard let field else { return }
        show(.none)
        if case let .date(remind) = row.action {
            if let mention = BlockCatalog.mention(remind: remind) {
                insertInline(mention.kind, replacing: field.textView.selectedRange)
            }
            return
        }
        run(row, in: field, turnsLine: false)
    }

    /// `turnsLine`: a block row changes the line that holds text instead of
    /// adding one after it. Only the slash menu asks for that: the `+` grid
    /// has no `/query` and always adds a block.
    private func run(_ row: BlockCatalog.Row, in field: BlockField, turnsLine: Bool) {
        switch row.action {
        case let .block(kind, level, props):
            insertOrTurn(field, kind: kind, level: level, props: props, turnsLine: turnsLine)
        case .linkToNote:
            startWikiLink()
        case let .attach(source):
            openAttachment(source)
        case let .link(kind):
            requestLink(kind)
        case let .source(kind):
            insertSource(field, kind: kind)
        case .view:
            requestView()
        case let .whiteboard(ink):
            insertWhiteboard(field, ink: ink)
        case let .columns(count):
            insertColumns(field, count: count)
        case .task:
            insertTask(field, turnsLine: turnsLine)
        case .date:
            break
        }
    }

    /// Desktop's `/math` and `/diagram` turn the caret's block into an empty
    /// one. A block holding text keeps it here and the new block goes after,
    /// as every other row does. Either way the source sheet opens on it.
    private func insertSource(_ field: BlockField, kind: String) {
        let blockId = field.blockId
        let sourceKind: BlockSourceRequest.Kind = kind == "diagram" ? .diagram : .math
        if field.textView.text.isEmpty {
            turnInto(InsertableBlock(kind: kind, name: "", symbol: ""))
            editSource(BlockSourceRequest(blockId: blockId, source: "", kind: sourceKind))
            return
        }
        commit(field) { [weak self] in
            guard let self, let model = self.model else { return }
            guard let newId = await model.insert(kind, after: blockId) else { return }
            self.history.record(.insert(blockId: newId, after: blockId, kind: kind, text: ""))
            self.editSource(BlockSourceRequest(blockId: newId, source: "", kind: sourceKind))
        }
    }

    /// Desktop's `/whiteboard`: the canvas is created first and the block
    /// written with its id after, so a failed create adds nothing to the
    /// note. The block replaces an empty paragraph with nothing nested under
    /// it and goes after any other block, and the board opens ready to draw on.
    private func insertWhiteboard(_ field: BlockField, ink: Bool) {
        guard let boards = whiteboards, let noteId = model?.noteId else { return }
        let blockId = field.blockId
        let blocks = blocks()
        let hasChildren = blocks.firstIndex { $0.id == blockId }.map { index in
            index + 1 < blocks.count && blocks[index + 1].depth > blocks[index].depth
        } ?? false
        let replaces = field.textView.text.isEmpty && field.block.kind == "paragraph" && !hasChildren
        let title = WhiteboardCopy.name(forNote: noteTitle())
        dismissKeyboard()
        commit(field) { [weak self] in
            guard let self, let model = self.model else { return }
            let canvas: CanvasRecord
            do {
                canvas = try await boards.create(title: title, ownerNoteId: noteId)
            } catch {
                self.failure = ErrorMapping.userFacing(error)
                return
            }
            guard let newId = await model.insert("whiteboard", after: blockId) else { return }
            let prop = BlockEdit.setProp(blockId: newId, name: "canvasId", value: canvas.id)
            await model.apply(prop)
            var step = EditorUndoStep.insert(blockId: newId, after: blockId, kind: "whiteboard", text: "")
            step.forwardProps = [prop]
            self.history.record(step)
            if replaces {
                let snapshot = await model.snapshot(blockId)
                await model.delete(blockId)
                if let snapshot { self.history.record(.delete(blockId: blockId, snapshot: snapshot)) }
            }
            self.editWhiteboard(WhiteboardEditRequest(canvasId: canvas.id, title: canvas.title ?? title, ink: ink))
        }
    }

    /// Desktop's `insertColumnList`: the column list replaces an empty
    /// paragraph with nothing nested under it, and goes after any other
    /// block. The caret goes to column one's paragraph once the redraw
    /// shows its id.
    ///
    /// The insert itself is not on the undo stack: undoing it means an edit
    /// addressed to the column list, which this surface never sends
    /// (`NoteColumns`). Removing the empty paragraph is, so undo brings that
    /// line back.
    private func insertColumns(_ field: BlockField, count: Int) {
        let blockId = field.blockId
        let blocks = blocks()
        let index = blocks.firstIndex { $0.id == blockId }
        let hasChildren = index.map { index in
            index + 1 < blocks.count && blocks[index + 1].depth > blocks[index].depth
        } ?? false
        // Inside a column the core lands the list after the column list
        // that holds the caret, as desktop does, so the line stays.
        let insideColumn = index.map { NoteColumns.isInsideColumn($0, in: blocks) } ?? false
        let replaces = field.textView.text.isEmpty && field.block.kind == "paragraph" && !hasChildren && !insideColumn
        commit(field) { [weak self] in
            guard let self, let model = self.model,
                  let listId = await model.insertColumnList(after: blockId, columns: count) else { return }
            self.pendingColumnFocus = listId
            guard replaces else { return }
            let snapshot = await model.snapshot(blockId)
            await model.delete(blockId)
            if let snapshot { self.history.record(.delete(blockId: blockId, snapshot: snapshot)) }
        }
    }

    /// Desktop's `/task`: the line becomes a checkbox that is not plain, and
    /// a task as soon as it has text. A block the line cannot turn into one
    /// (a `+` grid pick on a line with text) gets a new line after it.
    private func insertTask(_ field: BlockField, turnsLine: Bool) {
        let blockId = field.blockId
        let text = field.textView.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let turns = BlockActionTarget.textKinds.contains(field.block.kind) && (text.isEmpty || turnsLine)
        let previous = field.block.kind
        commit(field) { [weak self] in
            guard let self, let model = self.model else { return }
            let lineId: String
            if turns {
                if previous != "checkListItem" {
                    await model.turnInto(blockId, kind: "checkListItem")
                    self.history.record(.turnInto(blockId: blockId, from: previous, to: "checkListItem"))
                }
                await model.setProp(blockId, "plain", "false")
                lineId = blockId
            } else {
                guard let newId = await model.insert("checkListItem", after: blockId) else { return }
                self.history.record(.insert(blockId: newId, after: blockId, kind: "checkListItem", text: ""))
                lineId = newId
            }
            if turns, !text.isEmpty {
                await self.convertChecklist?(lineId)
                return
            }
            self.taskDrafts.insert(lineId)
            self.pendingFocus = lineId
        }
    }

    /// An empty block changes type, and so does a block with text when
    /// `turnsLine`: it keeps its text. Otherwise a block with text keeps it
    /// and gets the new block after (BlockNote's
    /// `insertOrUpdateBlockForSlashMenu`).
    private func insertOrTurn(_ field: BlockField, kind: String, level: Int?, props: [String: String], turnsLine: Bool) {
        let blockId = field.blockId
        let empty = field.textView.text.isEmpty
        if empty || turnsLine, kind != "divider" {
            // A table draws in the reload the turn itself triggers, so it
            // asks for the caret before that write rather than after it.
            if kind == "table" { pendingFocus = blockId }
            turnInto(InsertableBlock(kind: kind, name: "", symbol: "", level: level))
            commit(field) { [weak self] in
                guard let self, let model = self.model else { return }
                for (name, value) in props.sorted(by: { $0.key < $1.key }) {
                    await model.setProp(blockId, name, value)
                }
                if kind != "table" { self.focus(blockId) }
            }
            return
        }
        let previous = field.block.kind
        commit(field) { [weak self] in
            guard let self, let model = self.model else { return }
            if empty {
                // An empty block becomes the divider; the caret goes to a new
                // line after it.
                await model.turnInto(blockId, kind: "divider")
                self.history.record(.turnInto(blockId: blockId, from: previous, to: "divider"))
                guard let newId = await model.insert("paragraph", after: blockId) else { return }
                self.history.record(.insert(blockId: newId, after: blockId, kind: "paragraph", text: ""))
                self.pendingFocus = newId
                return
            }
            guard let newId = await model.insert(kind, after: blockId) else { return }
            if let level { await model.setProp(newId, "level", String(level)) }
            for (name, value) in props.sorted(by: { $0.key < $1.key }) {
                await model.setProp(newId, name, value)
            }
            self.history.record(.insert(blockId: newId, after: blockId, kind: kind, text: ""))
            guard kind == "divider" else {
                self.pendingFocus = newId
                return
            }
            guard let lineId = await model.insert("paragraph", after: newId) else { return }
            self.history.record(.insert(blockId: lineId, after: newId, kind: "paragraph", text: ""))
            self.pendingFocus = lineId
        }
    }
}
