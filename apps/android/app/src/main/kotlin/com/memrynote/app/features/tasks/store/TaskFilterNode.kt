package com.memrynote.app.features.tasks.store

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private fun List<String>.jsonArray() = JsonArray(map(::JsonPrimitive))

// Edit the wire tree in place by path, including indices occupied by newer, opaque values.
@JvmInline
value class TaskFilterNode(val json: JsonElement) {
    private val fields: Map<String, JsonElement> get() = (json as? JsonObject).orEmpty()

    fun text(key: String): String? = (fields[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    fun strings(key: String): List<String> = (fields[key] as? JsonArray).orEmpty().mapNotNull {
        (it as? JsonPrimitive)?.takeIf { value -> value.isString }?.content
    }

    val field: String get() = text("field").orEmpty()
    val op: String get() = text("op").orEmpty()
    val match: String get() = text("match") ?: "all"
    val isGroup: Boolean get() = fields["rules"] is JsonArray
    val rules: List<TaskFilterNode> get() = (fields["rules"] as? JsonArray).orEmpty().map(::TaskFilterNode)
    val leafCount: Int get() = if (isGroup) rules.sumOf { it.leafCount } else 1

    fun with(key: String, value: JsonElement) = TaskFilterNode(JsonObject(fields + (key to value)))

    fun withValues(key: String, values: List<String>): TaskFilterNode {
        val unknown = (fields[key] as? JsonArray).orEmpty().filterNot { it is JsonPrimitive && it.isString }
        return with(key, JsonArray(values.jsonArray() + unknown))
    }

    @Suppress("ReturnCount")
    fun updating(path: List<Int>, change: (TaskFilterNode) -> TaskFilterNode?): TaskFilterNode? {
        val index = path.firstOrNull() ?: return change(this)
        val children = rules.toMutableList()
        val child = children.getOrNull(index) ?: return this
        val next = child.updating(path.drop(1), change)
        if (next == null) children.removeAt(index) else children[index] = next
        return with("rules", JsonArray(children.map { it.json }))
    }

    fun append(node: TaskFilterNode) = with("rules", JsonArray(rules.map { it.json } + node.json))

    companion object {
        val operators = mapOf(
            "title" to listOf("contains", "notContains"),
            "status" to listOf("any", "none"),
            "priority" to listOf("any", "none"),
            "due" to listOf("is", "isNot"),
            "project" to listOf("any", "none"),
            "location" to listOf("any", "none"),
            "tags" to listOf("any", "all", "none", "empty", "notEmpty"),
            "repeat" to listOf("is"),
            "hasTime" to listOf("is")
        )

        fun group(match: String = "all") = TaskFilterNode(
            buildJsonObject {
                put("match", match)
                put("rules", JsonArray(emptyList()))
            }
        )

        fun rule(field: String) = TaskFilterNode(
            buildJsonObject {
                put("field", field)
                put("op", operators.getValue(field).first())
                when (field) {
                    "location" -> {
                        put("folderPaths", JsonArray(emptyList()))
                        put("noteIds", JsonArray(emptyList()))
                    }

                    "repeat" -> put("values", listOf("repeating").jsonArray())

                    "hasTime" -> put("values", listOf("with-time").jsonArray())

                    else -> put("values", JsonArray(emptyList()))
                }
            }
        )
    }
}

@Suppress("ReturnCount")
fun TaskFilterSpec.seededWithRules(): TaskFilterSpec {
    if (expression != null) return this
    var root = TaskFilterNode.group()
    fun add(field: String, values: List<String>) {
        if (values.isNotEmpty()) root = root.append(TaskFilterNode.rule(field).withValues("values", values))
    }
    add("status", statusIds)
    add("priority", priorities)
    if (dueDate.type == "custom") {
        val start = TaskDates.parseDay(dueDate.customStart) ?: return this
        val end = TaskDates.parseDay(dueDate.customEnd) ?: return this
        root = root.append(
            TaskFilterNode.rule("due").withValues("values", listOf("custom"))
                .with("dueStart", JsonPrimitive(start.toString()))
                .with("dueEnd", JsonPrimitive(end.toString()))
        )
    } else if (dueDate.type != "any") {
        add("due", listOf(dueDate.type))
    }
    add("project", projectIds)
    if (hasLocation) {
        root = root.append(
            TaskFilterNode.rule("location").withValues("folderPaths", folderPaths).withValues("noteIds", noteIds)
        )
    }
    add("tags", tags)
    if (repeatType != "all") add("repeat", listOf(repeatType))
    if (hasTime != "all") add("hasTime", listOf(hasTime))
    return if (root.rules.isEmpty()) {
        this
    } else {
        TaskFilterSpec(
            search = search,
            completion = completion,
            expression = root.json
        )
    }
}
