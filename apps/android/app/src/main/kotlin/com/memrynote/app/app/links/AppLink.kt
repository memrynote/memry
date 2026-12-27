package com.memrynote.app.app.links

import android.net.Uri
import com.memrynote.app.app.shell.VaultTab
import java.util.Locale

enum class TasksTabName(val id: String) {
    TODAY("today"),
    TOMORROW("tomorrow"),
    NEXT7("next7"),
    ALL("all");

    companion object {
        fun fromId(raw: String): TasksTabName? = entries.firstOrNull { it.id == raw }
    }
}

sealed interface TasksTarget {
    data object Current : TasksTarget

    data class Tab(val tab: TasksTabName) : TasksTarget

    data class Filter(val id: String) : TasksTarget
}

enum class CaptureKindName(val id: String, val tab: VaultTab) {
    INBOX("inbox", VaultTab.INBOX),
    TASK("task", VaultTab.TASKS),
    NOTE("note", VaultTab.NOTES),
    JOURNAL("journal", VaultTab.JOURNAL);

    companion object {
        fun fromId(raw: String): CaptureKindName? = entries.firstOrNull { it.id == raw }
    }
}

enum class ContinuationKind(val id: String) {
    NOTE("note"),
    JOURNAL("journal"),
    TASK("task")
}

sealed interface ContinuationItem {
    val kind: ContinuationKind
    val id: String

    data class Note(override val id: String) : ContinuationItem {
        override val kind: ContinuationKind = ContinuationKind.NOTE
    }

    data class JournalDay(val date: String) : ContinuationItem {
        override val kind: ContinuationKind = ContinuationKind.JOURNAL
        override val id: String = date
    }

    data class Task(override val id: String) : ContinuationItem {
        override val kind: ContinuationKind = ContinuationKind.TASK
    }

    fun toAppLink(vaultId: String): AppLink? {
        val destination =
            if (vaultId.isEmpty() || id.isEmpty()) {
                null
            } else {
                when (this) {
                    is Note -> AppLink.Destination.Note(id)
                    is Task -> AppLink.Destination.Task(id)
                    is JournalDay -> if (AppLink.isValidDateKey(date)) AppLink.Destination.JournalDay(date) else null
                }
            }
        return destination?.let { AppLink(destination = it, vaultId = vaultId) }
    }
}

@ConsistentCopyVisibility
data class AppLink private constructor(val destination: Destination, val vaultId: String?) {
    sealed interface Destination {
        sealed interface Item : Destination

        sealed interface Surface : Destination

        data class Task(val id: String) : Item

        data class Project(val id: String) : Item

        data class Note(val id: String) : Item

        data class JournalDay(val date: String) : Item

        data object JournalToday : Item

        data class InboxItem(val id: String) : Item

        data class Calendar(val date: String?, val event: String?) : Item

        data object Inbox : Surface

        data class Tasks(val target: TasksTarget) : Surface

        data object Notes : Surface

        data object Search : Surface

        data class Capture(val kind: CaptureKindName?) : Surface

        data object NewTask : Surface

        data object NewNote : Surface
    }

    val waitsForVaultReady: Boolean
        get() =
            when (destination) {
                Destination.Search,
                is Destination.Capture,
                Destination.NewNote -> true

                is Destination.Task,
                is Destination.Project,
                is Destination.Note,
                is Destination.JournalDay,
                Destination.JournalToday,
                is Destination.InboxItem,
                Destination.Inbox,
                is Destination.Calendar,
                is Destination.Tasks,
                Destination.Notes,
                Destination.NewTask -> false
            }

    fun toContinuationItem(): ContinuationItem? = when (val target = destination) {
        is Destination.Note -> ContinuationItem.Note(target.id)
        is Destination.Task -> ContinuationItem.Task(target.id)
        is Destination.JournalDay -> ContinuationItem.JournalDay(target.date)
        else -> null
    }

    fun toUriString(): String {
        val query = ArrayList<Pair<String, String>>()
        val hostAndPath = serializeHostAndPath(destination, query)
        if (!vaultId.isNullOrEmpty()) {
            query.add("vault" to vaultId)
        }
        val querySuffix =
            if (query.isEmpty()) {
                ""
            } else {
                query.joinToString(separator = "&", prefix = "?") { (k, v) ->
                    "${AppLinkCodec.encodeQueryComponent(k)}=${AppLinkCodec.encodeQueryComponent(v)}"
                }
            }
        return "$SCHEME://$hostAndPath$querySuffix"
    }

    fun toUri(): Uri = Uri.parse(toUriString())

    private fun serializeHostAndPath(target: Destination, query: MutableList<Pair<String, String>>): String =
        when (target) {
            is Destination.Item -> serializeItemPath(target, query)
            is Destination.Surface -> serializeSurfacePath(target, query)
        }

    private fun serializeItemPath(target: Destination.Item, query: MutableList<Pair<String, String>>): String =
        when (target) {
            is Destination.Task -> "task/${AppLinkCodec.encodePathSegment(target.id)}"
            is Destination.Project -> "project/${AppLinkCodec.encodePathSegment(target.id)}"
            is Destination.Note -> "note/${AppLinkCodec.encodePathSegment(target.id)}"
            is Destination.JournalDay -> "journal/${AppLinkCodec.encodePathSegment(target.date)}"
            Destination.JournalToday -> "journal/today"
            is Destination.InboxItem -> "inbox/${AppLinkCodec.encodePathSegment(target.id)}"
            is Destination.Calendar -> serializeCalendar(target, query)
        }

    private fun serializeSurfacePath(target: Destination.Surface, query: MutableList<Pair<String, String>>): String =
        when (target) {
            Destination.Inbox -> "inbox"
            is Destination.Tasks -> serializeTasks(target, query)
            Destination.Notes -> "notes"
            Destination.Search -> "search"
            is Destination.Capture -> serializeCapture(target, query)
            Destination.NewTask -> "new/task"
            Destination.NewNote -> "new/note"
        }

    private fun serializeCalendar(target: Destination.Calendar, query: MutableList<Pair<String, String>>): String {
        if (target.date != null && isValidDateKey(target.date)) {
            query.add("date" to target.date)
        }
        if (!target.event.isNullOrEmpty()) {
            query.add("event" to target.event)
        }
        return "calendar"
    }

    private fun serializeTasks(target: Destination.Tasks, query: MutableList<Pair<String, String>>): String {
        when (val sub = target.target) {
            TasksTarget.Current -> Unit
            is TasksTarget.Tab -> query.add("tab" to sub.tab.id)
            is TasksTarget.Filter -> query.add("filter" to sub.id)
        }
        return "tasks"
    }

    private fun serializeCapture(target: Destination.Capture, query: MutableList<Pair<String, String>>): String {
        if (target.kind != null) {
            query.add("kind" to target.kind.id)
        }
        return "capture"
    }

    companion object {
        const val SCHEME: String = "memry"
        const val MAX_URL_LENGTH: Int = 4096

        operator fun invoke(destination: Destination, vaultId: String? = null): AppLink = AppLink(
            destination = destination,
            vaultId = vaultId?.takeIf { it.isNotEmpty() }
        )

        fun parse(uri: Uri): AppLink? = parse(uri.toString())

        fun parse(raw: String): AppLink? = AppLinkParser.parse(raw)

        fun isValidDateKey(value: String): Boolean = AppLinkCodec.isValidDateKey(value)
    }
}

private object AppLinkParser {
    private const val SCHEME_SEPARATOR = "://"

    fun parse(raw: String): AppLink? {
        val components = splitComponents(raw)
        val segments = components?.let { AppLinkCodec.decodeSegments(it.rawPath) }
        val queryItems = if (components != null &&
            segments != null
        ) {
            AppLinkCodec.decodeQuery(components.rawQuery)
        } else {
            null
        }
        return if (components == null || segments == null || queryItems == null) {
            null
        } else {
            val vaultItem = queryItems.firstOrNull { it.first == "vault" }
            val vaultInvalid = vaultItem != null && vaultItem.second.isNullOrEmpty()
            val destination =
                if (vaultInvalid) {
                    null
                } else {
                    parseDestination(host = components.host, segments = segments, items = queryItems)
                }
            destination?.let { AppLink(destination = it, vaultId = vaultItem?.second) }
        }
    }

    private data class RawComponents(val host: String, val rawPath: String, val rawQuery: String?)

    private fun splitComponents(raw: String): RawComponents? {
        val withinLimit = raw.toByteArray(Charsets.UTF_8).size <= AppLink.MAX_URL_LENGTH
        val withoutFragment = if (withinLimit) raw.substringBefore('#') else ""
        val schemeSeparator = withoutFragment.indexOf(SCHEME_SEPARATOR)
        val hasMemryScheme =
            withinLimit &&
                schemeSeparator > 0 &&
                withoutFragment.substring(0, schemeSeparator).lowercase(Locale.ROOT) == AppLink.SCHEME
        return if (!hasMemryScheme) {
            null
        } else {
            val remainder = withoutFragment.substring(schemeSeparator + SCHEME_SEPARATOR.length)
            val queryStart = remainder.indexOf('?')
            val authorityAndPath = if (queryStart >= 0) remainder.substring(0, queryStart) else remainder
            val rawQuery = if (queryStart >= 0) remainder.substring(queryStart + 1) else null
            val pathStart = authorityAndPath.indexOf('/')
            val rawHost = if (pathStart >= 0) authorityAndPath.substring(0, pathStart) else authorityAndPath
            val rawPath = if (pathStart >= 0) authorityAndPath.substring(pathStart) else ""
            val validHost = rawHost.isNotEmpty() && !rawHost.contains('@') && !rawHost.contains(':')
            if (validHost) RawComponents(rawHost.lowercase(Locale.ROOT), rawPath, rawQuery) else null
        }
    }

    private fun parseDestination(
        host: String,
        segments: List<String>,
        items: List<Pair<String, String?>>
    ): AppLink.Destination? = parseSingleItem(host, segments) ?: when (host) {
        "journal" -> parseJournal(segments)
        "inbox" -> parseInbox(segments)
        "calendar" -> parseCalendar(segments, items)
        "tasks" -> parseTasks(segments, items)
        "notes" -> if (segments.isEmpty()) AppLink.Destination.Notes else null
        "search" -> if (segments.isEmpty()) AppLink.Destination.Search else null
        "capture" -> parseCapture(segments, items)
        "new" -> parseNew(segments)
        else -> null
    }

    private fun parseSingleItem(host: String, segments: List<String>): AppLink.Destination? {
        if (segments.size != 1) return null
        return when (host) {
            "task" -> AppLink.Destination.Task(segments[0])
            "project" -> AppLink.Destination.Project(segments[0])
            "note" -> AppLink.Destination.Note(segments[0])
            else -> null
        }
    }

    private fun parseInbox(segments: List<String>): AppLink.Destination? = when (segments.size) {
        0 -> AppLink.Destination.Inbox
        1 -> AppLink.Destination.InboxItem(segments[0])
        else -> null
    }

    private fun parseJournal(segments: List<String>): AppLink.Destination? = when (segments.size) {
        0 -> AppLink.Destination.JournalToday

        1 -> {
            val segment = segments[0]
            when {
                segment.lowercase(Locale.ROOT) == "today" -> AppLink.Destination.JournalToday
                AppLinkCodec.isValidDateKey(segment) -> AppLink.Destination.JournalDay(segment)
                else -> null
            }
        }

        else -> null
    }

    private fun parseCalendar(segments: List<String>, items: List<Pair<String, String?>>): AppLink.Destination? {
        val rawDate = items.firstOrNull { it.first == "date" }?.second
        val date = rawDate?.takeIf { AppLinkCodec.isValidDateKey(it) }
        return if (segments.isEmpty()) {
            val event = items.firstOrNull { it.first == "event" }?.second?.takeIf { it.isNotEmpty() }
            AppLink.Destination.Calendar(date = date, event = event)
        } else {
            val isDesktopEventForm =
                segments.size == 2 &&
                    segments[0].lowercase(Locale.ROOT) == "event" &&
                    segments[1].isNotEmpty()
            if (isDesktopEventForm) AppLink.Destination.Calendar(date = date, event = segments[1]) else null
        }
    }

    private fun parseTasks(segments: List<String>, items: List<Pair<String, String?>>): AppLink.Destination? {
        if (segments.isNotEmpty()) return null
        val tabItem = items.firstOrNull { it.first == "tab" }
        val filterItem = items.firstOrNull { it.first == "filter" }
        return when {
            tabItem != null && filterItem != null -> null

            tabItem != null ->
                tabItem.second
                    ?.lowercase(Locale.ROOT)
                    ?.let { TasksTabName.fromId(it) }
                    ?.let { AppLink.Destination.Tasks(TasksTarget.Tab(it)) }

            filterItem != null ->
                filterItem.second
                    ?.takeIf { it.isNotEmpty() }
                    ?.let { AppLink.Destination.Tasks(TasksTarget.Filter(it)) }

            else -> AppLink.Destination.Tasks(TasksTarget.Current)
        }
    }

    private fun parseCapture(segments: List<String>, items: List<Pair<String, String?>>): AppLink.Destination? {
        if (segments.isNotEmpty()) return null
        val kindItem = items.firstOrNull { it.first == "kind" }
        return if (kindItem == null) {
            AppLink.Destination.Capture(kind = null)
        } else {
            kindItem.second
                ?.lowercase(Locale.ROOT)
                ?.let { CaptureKindName.fromId(it) }
                ?.let { AppLink.Destination.Capture(kind = it) }
        }
    }

    private fun parseNew(segments: List<String>): AppLink.Destination? = if (segments.size != 1) {
        null
    } else {
        when (segments[0].lowercase(Locale.ROOT)) {
            "task" -> AppLink.Destination.NewTask
            "note" -> AppLink.Destination.NewNote
            else -> null
        }
    }
}
