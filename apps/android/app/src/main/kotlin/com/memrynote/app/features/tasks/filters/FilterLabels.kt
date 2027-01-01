package com.memrynote.app.features.tasks.filters

import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.features.tasks.store.TaskFilterNode
import com.memrynote.app.features.tasks.store.TasksData

@Suppress("LongParameterList")
internal class FilterLabels(
    val fields: Map<String, String>,
    val choices: Map<String, Map<String, String>>,
    val operators: Map<String, String>,
    val matches: Map<String, String>,
    private val and: String,
    private val or: String,
    private val not: String
) {
    fun summary(root: TaskFilterNode): String = sentence(root, true)

    private fun sentence(node: TaskFilterNode, top: Boolean): String {
        if (!node.isGroup) return leaf(node)
        val parts = node.rules.map { sentence(it, false) }.filter { it.isNotBlank() }
        val joined = parts.joinToString(if (node.match == "all") " $and " else " $or ")
        return when {
            parts.isEmpty() -> ""
            node.match == "none" -> not.replace("%1\$s", "( $joined )")
            top || parts.size == 1 -> joined
            else -> "( $joined )"
        }
    }

    private fun leaf(node: TaskFilterNode): String {
        val field = fields[node.field] ?: return ""
        val values = when {
            node.op in listOf("empty", "notEmpty") -> listOfNotNull(operators[node.op])

            node.field == "location" ->
                node.strings("folderPaths").map { it.substringAfterLast('/') } + node.strings("noteIds")

            else -> node.strings("values").filter { it.isNotBlank() }.map {
                if (node.field == "due" && it == "custom") {
                    "${node.text("dueStart") ?: "…"} – ${node.text("dueEnd") ?: "…"}"
                } else {
                    choices[node.field]?.get(it) ?: it
                }
            }
        }
        val words = "$field ${values.joinToString()}"
        return when {
            values.isEmpty() -> ""
            node.op in listOf("none", "isNot", "notContains") -> not.replace("%1\$s", words)
            else -> words
        }
    }
}

@Suppress("LongMethod")
@Composable
internal fun filterLabels(data: TasksData): FilterLabels {
    val projects = data.projects.filter { it.archivedAt == null }
    val any = stringResource(R.string.tasks_filter_any)
    val choices = mapOf(
        "project" to projects.associate { it.id to it.name },
        "priority" to mapOf(
            "urgent" to stringResource(R.string.tasks_priority_urgent),
            "high" to stringResource(R.string.tasks_priority_high),
            "medium" to stringResource(R.string.tasks_priority_medium),
            "low" to stringResource(R.string.tasks_priority_low),
            "none" to stringResource(R.string.tasks_priority_none)
        ),
        "tags" to data.ordered.flatMap { it.tags }.distinct().sorted().associateWith { "#$it" },
        "status" to projects.flatMap { p -> p.statuses.map { it.id to "${p.name} · ${it.name}" } }.toMap(),
        "due" to mapOf(
            "any" to any,
            "none" to stringResource(R.string.tasks_group_no_due_date),
            "overdue" to stringResource(R.string.tasks_group_overdue),
            "today" to stringResource(R.string.tasks_tab_today),
            "tomorrow" to stringResource(R.string.tasks_tab_tomorrow),
            "this-week" to stringResource(R.string.tasks_group_this_week),
            "next-week" to stringResource(R.string.tasks_row_next_week),
            "this-month" to stringResource(R.string.tasks_filter_month),
            "custom" to stringResource(R.string.tasks_filter_custom)
        ),
        "repeat" to mapOf(
            "all" to any,
            "repeating" to stringResource(R.string.tasks_filter_repeating),
            "one-time" to stringResource(R.string.tasks_filter_once)
        ),
        "hasTime" to mapOf(
            "all" to any,
            "with-time" to stringResource(R.string.tasks_filter_timed),
            "without-time" to stringResource(R.string.tasks_filter_untimed)
        ),
        "completion" to mapOf(
            "active" to stringResource(R.string.tasks_filter_active),
            "completed" to stringResource(R.string.tasks_filter_completed),
            "all" to stringResource(R.string.tasks_tab_all),
            "archived" to stringResource(R.string.tasks_tab_archived)
        )
    )
    return FilterLabels(
        fields = mapOf(
            "title" to stringResource(R.string.tasks_sort_field_title),
            "project" to stringResource(R.string.tasks_project_scope),
            "priority" to stringResource(R.string.tasks_sort_field_priority),
            "tags" to stringResource(R.string.tasks_detail_field_tags),
            "status" to stringResource(R.string.tasks_sort_field_status),
            "due" to stringResource(R.string.tasks_sort_field_due_date),
            "repeat" to stringResource(R.string.tasks_filter_repeat),
            "hasTime" to stringResource(R.string.tasks_filter_time),
            "location" to stringResource(R.string.tasks_filter_location),
            "completion" to stringResource(R.string.tasks_filter_show)
        ),
        choices = choices,
        operators = mapOf(
            "contains" to stringResource(R.string.tasks_filter_contains),
            "notContains" to stringResource(R.string.tasks_filter_not_contains),
            "any" to stringResource(R.string.tasks_filter_is_any),
            "none" to stringResource(R.string.tasks_filter_is_none),
            "all" to stringResource(R.string.tasks_filter_has_all),
            "empty" to stringResource(R.string.tasks_filter_empty),
            "notEmpty" to stringResource(R.string.tasks_filter_not_empty),
            "is" to stringResource(R.string.tasks_filter_is),
            "isNot" to stringResource(R.string.tasks_filter_is_not)
        ),
        matches = mapOf(
            "all" to stringResource(R.string.tasks_filter_all),
            "any" to stringResource(R.string.tasks_filter_any_match),
            "none" to stringResource(R.string.tasks_filter_none)
        ),
        and = stringResource(R.string.tasks_filter_and),
        or = stringResource(R.string.tasks_filter_or),
        not = stringResource(R.string.tasks_filter_not)
    )
}
