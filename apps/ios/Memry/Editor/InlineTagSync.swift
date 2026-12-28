//
//  InlineTagSync.swift
//  A `#tag` in the body is one of the note's tags, as on desktop
//  (`extractInlineTags` and `handleInlineTagsChange` in `pages/note.tsx`).
//

import MemryCore

@MainActor
enum InlineTagSync {
    /// The body's tags: each `hashTag` node and each `#tag` typed as text,
    /// deduplicated case-insensitively with the first spelling kept. Not in a
    /// code block, whose text is literal.
    static func tags(in blocks: [Block]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for block in blocks where block.kind != "codeBlock" {
            for tag in tags(in: block) where seen.insert(tag.lowercased()).inserted {
                out.append(tag)
            }
        }
        return out
    }

    /// Raw tags in a single block in document order (not deduplicated).
    static func tags(in block: Block) -> [String] {
        guard block.kind != "codeBlock" else { return [] }
        var out: [String] = []
        for run in block.inline {
            if run.marks.contains("hashTag") {
                let tag = NoteInline.tagName(of: run)
                if !tag.isEmpty { out.append(tag) }
            } else if !BlockText.isNode(run), run.text.contains("#") {
                for match in HashTagText.matches(in: run.text) where !match.tag.isEmpty {
                    out.append(match.tag)
                }
            }
        }
        return out
    }

    /// The note's tags after the body went from `previous` to `current`: a
    /// tag that appeared is added, and one that left the body is removed if
    /// the note has it. A tag the body never mentioned is left alone, so one
    /// added from the tags row survives. `nil` when nothing changes.
    static func next(noteTags: [String], previous: [String], current: [String]) -> [String]? {
        let before = Set(previous.map { $0.lowercased() })
        let after = Set(current.map { $0.lowercased() })
        let has = Set(noteTags.map { $0.lowercased() })
        let added = current.filter { !before.contains($0.lowercased()) && !has.contains($0.lowercased()) }
        let removed = before.subtracting(after)
        guard !added.isEmpty || noteTags.contains(where: { removed.contains($0.lowercased()) }) else { return nil }
        return noteTags.filter { !removed.contains($0.lowercased()) } + added
    }
}

/// Incremental per-block cache for `InlineTagSync.tags(in:)`. On edits,
/// inserts, deletes, splits, merges, reorders, and undo/redo, only blocks
/// whose `(id, kind, inline)` changed are re-scanned for `#tag` matches.
@MainActor
struct InlineTagTracker {
    private struct Entry {
        let id: String?
        let kind: String
        let inline: [InlineRun]
        let tags: [String]
    }

    private var trackedNoteId: String?
    private var entries: [Entry] = []
    private var currentTags: [String] = []
    private var seen: (noteId: String, tags: [String])?

    mutating func tags(noteId: String, in blocks: [Block]) -> [String] {
        if trackedNoteId != noteId {
            trackedNoteId = noteId
            entries = []
            currentTags = []
        }
        let oldCount = entries.count
        let newCount = blocks.count
        let minCount = min(oldCount, newCount)

        var prefix = 0
        while prefix < minCount, Self.matches(entries[prefix], blocks[prefix]) {
            prefix += 1
        }

        var suffix = 0
        while suffix < (minCount - prefix),
              Self.matches(entries[oldCount - 1 - suffix], blocks[newCount - 1 - suffix]) {
            suffix += 1
        }

        let oldEnd = oldCount - suffix
        let newEnd = newCount - suffix
        if prefix == oldEnd && prefix == newEnd {
            return currentTags
        }

        let oldMidCount = oldEnd - prefix
        let newMidCount = newEnd - prefix
        var reusableById: [String: Entry] = [:]
        if oldMidCount > 4 && newMidCount > 4 {
            reusableById.reserveCapacity(oldMidCount)
            for i in prefix ..< oldEnd {
                if let id = entries[i].id, reusableById[id] == nil {
                    reusableById[id] = entries[i]
                }
            }
        }

        var oldSliceHadTags = false
        for i in prefix ..< oldEnd where !entries[i].tags.isEmpty {
            oldSliceHadTags = true
            break
        }

        var replacement: [Entry] = []
        replacement.reserveCapacity(newMidCount)
        var newSliceHasTags = false
        for i in prefix ..< newEnd {
            let block = blocks[i]
            if let id = block.id, let cached = reusableById[id], Self.matches(cached, block) {
                if !cached.tags.isEmpty { newSliceHasTags = true }
                replacement.append(cached)
            } else {
                let extracted = InlineTagSync.tags(in: block)
                if !extracted.isEmpty { newSliceHasTags = true }
                replacement.append(Entry(id: block.id, kind: block.kind, inline: block.inline, tags: extracted))
            }
        }

        let tagsUnchanged: Bool
        if !oldSliceHadTags && !newSliceHasTags {
            tagsUnchanged = true
        } else if oldMidCount == newMidCount {
            var same = true
            for offset in 0 ..< oldMidCount where entries[prefix + offset].tags != replacement[offset].tags {
                same = false
                break
            }
            tagsUnchanged = same
        } else {
            tagsUnchanged = false
        }

        entries.replaceSubrange(prefix ..< oldEnd, with: replacement)

        if !tagsUnchanged {
            currentTags = rebuildTags()
        }
        return currentTags
    }

    mutating func nextTags(
        noteId: String,
        blocks: [Block],
        noteTags: [String]?,
        canEdit: Bool
    ) -> [String]? {
        let current = tags(noteId: noteId, in: blocks)
        guard let previous = seen, previous.noteId == noteId, let noteTags, canEdit else {
            if noteTags != nil { seen = (noteId, current) }
            return nil
        }
        seen = (noteId, current)
        return InlineTagSync.next(noteTags: noteTags, previous: previous.tags, current: current)
    }

    private func rebuildTags() -> [String] {
        var seenLower = Set<String>()
        var out: [String] = []
        for entry in entries where !entry.tags.isEmpty {
            for tag in entry.tags where seenLower.insert(tag.lowercased()).inserted {
                out.append(tag)
            }
        }
        return out
    }

    private static func matches(_ entry: Entry, _ block: Block) -> Bool {
        entry.id == block.id && entry.kind == block.kind && entry.inline == block.inline
    }
}
