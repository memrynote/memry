package com.memrynote.app.app.scaffold

import com.memrynote.core.coreVersion
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

sealed interface ScaffoldState {
    data object Loading : ScaffoldState

    data class Ready(val coreVersion: String) : ScaffoldState

    data object Failed : ScaffoldState
}

class ScaffoldStore(
    private val readVersion: () -> String = ::coreVersion,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO
) {
    private val value = MutableStateFlow<ScaffoldState>(ScaffoldState.Loading)
    val state: StateFlow<ScaffoldState> = value.asStateFlow()

    suspend fun load() {
        value.value =
            try {
                ScaffoldState.Ready(withContext(dispatcher) { readVersion() })
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: UnsatisfiedLinkError) {
                ScaffoldState.Failed
            } catch (_: Exception) {
                ScaffoldState.Failed
            }
    }
}
