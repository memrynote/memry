package com.memrynote.app.features.tasks.store

import com.memrynote.app.core.UiText
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.ParsedDate
import com.memrynote.core.TaskChange
import com.memrynote.core.isTaskTimeInProgress
import com.memrynote.core.parseTaskDate
import com.memrynote.core.predictTaskDate
import com.memrynote.core.predictTaskRepeat
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow

interface TaskParsing {
    fun parseDate(input: String, now: String): ParsedDate?

    fun predictDate(query: String, now: String): String?

    fun isTimeInProgress(query: String, now: String): Boolean

    fun predictRepeat(query: String): String?
}

object CoreTaskParsing : TaskParsing {
    override fun parseDate(input: String, now: String): ParsedDate? = parseTaskDate(input = input, now = now)

    override fun predictDate(query: String, now: String): String? = predictTaskDate(query = query, now = now)

    override fun isTimeInProgress(query: String, now: String): Boolean = isTaskTimeInProgress(query = query, now = now)

    override fun predictRepeat(query: String): String? = predictTaskRepeat(query = query)
}

interface TasksSync {
    fun request()

    suspend fun syncNow()

    val passes: StateFlow<Int>
    val isSyncing: StateFlow<Boolean>
    val failures: SharedFlow<UserFacingError>
}

interface TasksViewStateStorage {
    suspend fun read(vaultId: String): TasksViewState?

    suspend fun write(vaultId: String, state: TasksViewState)
}

data class TasksToastKey(val message: UiText, val change: TaskChange?)

data class TasksUndo(val message: UiText, val change: TaskChange)
