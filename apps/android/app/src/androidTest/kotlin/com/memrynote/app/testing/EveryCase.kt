package com.memrynote.app.testing

@Suppress("TooGenericExceptionCaught")
fun <T> assertEveryCase(cases: List<T>, name: (T) -> String, check: (T) -> Unit) {
    if (cases.isEmpty()) {
        throw AssertionError("expected at least one case")
    }
    val failures = mutableListOf<String>()
    for (item in cases) {
        try {
            check(item)
        } catch (error: Throwable) {
            val detail = error.message?.takeIf { it.isNotBlank() } ?: error::class.simpleName ?: "failed"
            failures.add("${name(item)}: $detail")
        }
    }
    if (failures.isNotEmpty()) {
        throw AssertionError(
            "${failures.size} of ${cases.size} cases failed\n${failures.joinToString("\n")}"
        )
    }
}
