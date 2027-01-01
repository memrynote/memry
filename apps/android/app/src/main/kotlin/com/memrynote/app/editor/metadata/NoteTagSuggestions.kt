package com.memrynote.app.editor.metadata

object NoteTagSuggestions {
    private const val LIMIT = 24

    fun matching(query: String, all: List<String>, current: List<String>): List<String> {
        val typed = query.trim().lowercase()
        val carried = current.map { it.lowercase() }.toSet()
        return all.asSequence().filter { it.lowercase() !in carried && typed in it.lowercase() }.take(LIMIT).toList()
    }

    fun createCandidate(query: String, all: List<String>, current: List<String>): String? =
        query.trim().takeIf { it.isNotEmpty() && (all + current).none { name -> name.equals(it, true) } }

    fun commitTarget(query: String, all: List<String>): String? =
        query.trim().takeIf { it.isNotEmpty() }?.let { typed -> all.find { it.equals(typed, true) } ?: typed }
}

object NoteNames {
    fun replacing(old: String?, typed: String, names: List<String>): List<String> {
        val next = typed.trim().ifEmpty { null }
        return if (old == null) names + listOfNotNull(next) else names.mapNotNull { if (it == old) next else it }
    }
}

object PropertyReorder {
    fun move(order: List<String>, from: Int, to: Int): List<String> =
        order.toMutableList().apply { add(to, removeAt(from)) }
}
