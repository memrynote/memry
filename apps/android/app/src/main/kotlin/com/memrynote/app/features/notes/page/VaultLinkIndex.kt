package com.memrynote.app.features.notes.page

import com.memrynote.core.NoteSummary
import com.memrynote.core.TagSummary
import java.util.Locale

private const val HASH_LOAD_NUMERATOR = 4
private const val HASH_LOAD_DENOMINATOR = 3

class VaultLinkIndex(
    val notes: List<NoteSummary>,
    val tags: List<TagSummary>,
    val titles: Set<String>,
    val paths: Set<String>,
    val tagColors: Map<String, String>,
    val tagNames: List<String>
) {
    val titleExists: ((String) -> Boolean)? =
        if (notes.isEmpty()) {
            null
        } else {
            { target ->
                WikiTargets.names(target, titles = titles, paths = paths) ||
                    JournalLink.dateFromWikiTarget(target) != null
            }
        }

    fun replacingNotes(notes: List<NoteSummary>): VaultLinkIndex {
        val (nextTitles, nextPaths) = buildNotes(notes)
        return VaultLinkIndex(
            notes = notes,
            tags = tags,
            titles = nextTitles,
            paths = nextPaths,
            tagColors = tagColors,
            tagNames = tagNames
        )
    }

    fun replacingTags(tags: List<TagSummary>): VaultLinkIndex {
        val (nextColors, nextNames) = buildTags(tags)
        return VaultLinkIndex(
            notes = notes,
            tags = tags,
            titles = titles,
            paths = paths,
            tagColors = nextColors,
            tagNames = nextNames
        )
    }

    companion object {
        val EMPTY: VaultLinkIndex =
            VaultLinkIndex(
                notes = emptyList(),
                tags = emptyList(),
                titles = emptySet(),
                paths = emptySet(),
                tagColors = emptyMap(),
                tagNames = emptyList()
            )

        fun build(notes: List<NoteSummary>, tags: List<TagSummary>): VaultLinkIndex {
            val (titles, paths) = buildNotes(notes)
            val (colors, names) = buildTags(tags)
            return VaultLinkIndex(
                notes = notes,
                tags = tags,
                titles = titles,
                paths = paths,
                tagColors = colors,
                tagNames = names
            )
        }

        internal fun pathKey(folderPath: String?, lowerTitle: String): String {
            val trimmed = folderPath?.trim('/').orEmpty()
            return if (trimmed.isEmpty()) lowerTitle else "${trimmed.lowercase(Locale.ROOT)}/$lowerTitle"
        }

        private fun hashCapacity(count: Int): Int = (count * HASH_LOAD_NUMERATOR) / HASH_LOAD_DENOMINATOR + 1

        private fun buildNotes(notes: List<NoteSummary>): Pair<Set<String>, Set<String>> {
            if (notes.isEmpty()) return emptySet<String>() to emptySet()
            val capacity = hashCapacity(notes.size)
            val titles = HashSet<String>(capacity)
            val paths = HashSet<String>(capacity)
            for (note in notes) {
                val lowerTitle = note.title.lowercase(Locale.ROOT)
                titles.add(lowerTitle)
                paths.add(pathKey(note.folderPath, lowerTitle))
            }
            return titles to paths
        }

        private fun buildTags(tags: List<TagSummary>): Pair<Map<String, String>, List<String>> {
            if (tags.isEmpty()) return emptyMap<String, String>() to emptyList()
            val colors = HashMap<String, String>(hashCapacity(tags.size))
            val names = ArrayList<String>(tags.size)
            for (tag in tags) {
                names.add(tag.name)
                val color = tag.color?.takeIf { it.isNotEmpty() } ?: continue
                colors[tag.name.lowercase(Locale.ROOT)] = color
            }
            return colors to names
        }
    }
}
