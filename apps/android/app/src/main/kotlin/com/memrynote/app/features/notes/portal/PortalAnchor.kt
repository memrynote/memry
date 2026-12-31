package com.memrynote.app.features.notes.portal

import com.memrynote.core.InlineRun

private fun isPortalSpace(c: Char): Boolean = c == ' ' || c in '\t'..'\r' || c == '\u00a0'

private fun anchorCut(runs: List<InlineRun>): Int? {
    if (runs.none { '^' in it.text }) return null
    val text = runs.joinToString("") { it.text }.trimEnd(::isPortalSpace)
    val caret = text.lastIndexOf('^')
    val separate = caret == 0 || isPortalSpace(text[caret - 1])
    return if (separate && PortalFence.isAnchor(text.substring(caret + 1))) caret - 1 else null
}

internal fun strippedAnchor(runs: List<InlineRun>): List<InlineRun> {
    var left = anchorCut(runs) ?: return runs
    return buildList {
        for (run in runs) {
            if (left <= 0) break
            add(if (run.text.length <= left) run else run.copy(text = run.text.take(left)))
            left -= run.text.length
        }
    }
}
