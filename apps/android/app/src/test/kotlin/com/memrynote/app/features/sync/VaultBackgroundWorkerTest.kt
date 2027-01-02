package com.memrynote.app.features.sync

import android.app.Application
import android.content.Context
import androidx.work.ListenableWorker
import com.memrynote.app.app.AppGraph
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.LogLevel
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.AppPhase
import com.memrynote.core.NoHandle
import com.memrynote.core.Reachable
import com.memrynote.core.SyncException
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VaultBackgroundWorkerTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class FakeApplication : Application() {
        override fun getApplicationContext(): Context = this
    }

    private class RecordingWorkScheduler : VaultWorkScheduler {
        var periodicCount = 0
        var finishCount = 0
        var cancelCount = 0

        override fun enqueuePeriodic() {
            periodicCount += 1
        }

        override fun enqueueFinish() {
            finishCount += 1
        }

        override fun cancelAll() {
            cancelCount += 1
        }
    }

    @Test
    fun noOpenVaultSucceedsWithoutWork() = runTest(mainDispatcherRule.dispatcher) {
        val runner =
            VaultBackgroundRunner(
                vaultProvider = { null },
                reachability = { Reachable.WIFI },
                mapping = { testErrorMapping() },
                notifyExpiring = {}
            )
        assertEquals(ListenableWorker.Result.success(), runner.run(null))
        assertEquals(ListenableWorker.Result.success(), runner.run(WorkManagerVaultWorkScheduler.KIND_FINISH))
    }

    @Test
    fun periodicRunExecutesSyncThenTasksInOrderSkipsSyncOfflineAndContinuesPastTaskFailure() =
        runTest(mainDispatcherRule.dispatcher) {
            val order = mutableListOf<String>()
            val filler =
                FakeVaultFilling().apply {
                    isFirstSyncCompleteFn = { true }
                    syncNowFn = {
                        order.add("sync")
                        emptySyncPassSummary()
                    }
                }
            val graph = buildSyncableGraph(filler, backgroundScope)
            graph.fill?.runBegin()
            graph.backgroundTasks.register("first") { order.add("first") }
            graph.backgroundTasks.register("failing") {
                order.add("failing")
                throw SyncException.Locked()
            }
            graph.backgroundTasks.register("second") { order.add("second") }

            val logs = mutableListOf<Pair<LogLevel, String>>()
            var currentReachable = Reachable.WIFI
            val runner =
                VaultBackgroundRunner(
                    vaultProvider = { graph },
                    reachability = { currentReachable },
                    mapping = { testErrorMapping() },
                    notifyExpiring = {},
                    log = capturingLog(logs)
                )

            assertEquals(ListenableWorker.Result.success(), runner.run(null))
            assertEquals(listOf("sync", "first", "failing", "second"), order)
            assertTrue(logs.contains(LogLevel.ERROR to "a background task failed [code=sync.locked]"))

            order.clear()
            currentReachable = Reachable.OFFLINE
            assertEquals(ListenableWorker.Result.success(), runner.run(null))
            assertEquals(listOf("first", "failing", "second"), order)

            order.clear()
            graph.sync.start()
            graph.sync.request()
            assertEquals(ListenableWorker.Result.success(), runner.run(WorkManagerVaultWorkScheduler.KIND_FINISH))
            assertTrue(order.contains("sync"))
            graph.close()
        }

    @Test
    fun completionAfterRetirementCannotRunTasksForEitherOpening() = runTest(mainDispatcherRule.dispatcher) {
        var active: VaultGraph? = null
        val replacement = buildSyncableGraph(FakeVaultFilling(), backgroundScope)
        val filler = FakeVaultFilling().apply {
            isFirstSyncCompleteFn = { true }
            syncNowFn = {
                active = replacement
                emptySyncPassSummary()
            }
        }
        val original = buildSyncableGraph(filler, backgroundScope)
        original.fill?.runBegin()
        active = original
        var tasks = 0
        original.backgroundTasks.register("old") { tasks++ }
        replacement.backgroundTasks.register("replacement") { tasks++ }
        val runner = VaultBackgroundRunner({ active }, { Reachable.WIFI }, { testErrorMapping() }, {})
        runner.run(null)
        assertTrue(active === replacement)
        assertEquals(0, tasks)
        original.close()
        replacement.close()
    }

    private suspend fun buildSyncableGraph(
        filler: VaultFilling,
        bgScope: kotlinx.coroutines.CoroutineScope
    ): VaultGraph {
        val app = AppGraph(FakeApplication(), workSchedulerOverride = RecordingWorkScheduler())
        val phase = MutableStateFlow(AppPhase.FOREGROUND)
        val reachFlow = MutableStateFlow(Reachable.WIFI)
        val telemetry = startedTestTelemetry(bgScope, mainDispatcherRule.dispatcher)
        val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), bgScope, log = silentLog())
        return VaultGraph(
            app = app,
            summary = VaultSummary(id = "v1", name = "Work"),
            vault = Vault(NoHandle),
            directory = File("/tmp/memry-bg-test"),
            filler = filler,
            phaseFlow = phase,
            reachabilityFlow = reachFlow,
            currentReachability = { reachFlow.value },
            downloadSetting = { AttachmentDownload.WIFI },
            errorMappingProvider = ::testErrorMapping,
            syncTelemetryProvider = { syncTelemetry },
            syncLog = silentLog(),
            coreLog = silentLog(),
            wireLifecycleTriggers = false
        )
    }

    @Test
    fun cancellationNotifiesExpiringAndRethrows() = runTest(mainDispatcherRule.dispatcher) {
        val app = AppGraph(FakeApplication(), workSchedulerOverride = RecordingWorkScheduler())
        val graph =
            VaultGraph(
                app = app,
                summary = VaultSummary(id = "v1", name = "Local"),
                vault = Vault(NoHandle),
                directory = File("/tmp/memry-bg-cancel"),
                filler = null,
                errorMappingProvider = ::testErrorMapping,
                syncLog = silentLog(),
                coreLog = silentLog(),
                wireLifecycleTriggers = false
            )
        graph.backgroundTasks.register("cancelled") {
            throw CancellationException("work stopped")
        }
        var expiringCalls = 0
        val runner =
            VaultBackgroundRunner(
                vaultProvider = { graph },
                reachability = { Reachable.WIFI },
                mapping = { testErrorMapping() },
                notifyExpiring = { expiringCalls += 1 }
            )

        var caught = false
        try {
            runner.run(null)
        } catch (_: CancellationException) {
            runner.onExpiring()
            caught = true
        }
        assertTrue(caught)
        assertEquals(1, expiringCalls)
        graph.close()
    }
}
