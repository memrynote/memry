package com.memrynote.app.features.sync

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.memrynote.app.MemryApplication
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.core.AuthState
import com.memrynote.core.Reachable
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

class BackgroundTasks {
    private val lock = Any()
    private val entries = mutableListOf<Pair<String, suspend (VaultGraph) -> Unit>>()

    fun register(name: String, task: suspend (VaultGraph) -> Unit) {
        synchronized(lock) {
            entries.add(name to task)
        }
    }

    fun snapshot(): List<Pair<String, suspend (VaultGraph) -> Unit>> = synchronized(lock) {
        entries.toList()
    }
}

interface VaultWorkScheduler {
    fun enqueuePeriodic()

    fun enqueueFinish()

    fun cancelAll()
}

class WorkManagerVaultWorkScheduler(private val context: Context) : VaultWorkScheduler {
    override fun enqueuePeriodic() {
        val request =
            PeriodicWorkRequestBuilder<VaultBackgroundWorker>(
                PERIODIC_INTERVAL_MINUTES,
                TimeUnit.MINUTES
            ).build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            UNIQUE_PERIODIC_WORK,
            ExistingPeriodicWorkPolicy.KEEP,
            request
        )
    }

    override fun enqueueFinish() {
        val request =
            OneTimeWorkRequestBuilder<VaultBackgroundWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setInputData(workDataOf(KEY_KIND to KIND_FINISH))
                .build()
        WorkManager.getInstance(context).enqueueUniqueWork(
            UNIQUE_FINISH_WORK,
            ExistingWorkPolicy.KEEP,
            request
        )
    }

    override fun cancelAll() {
        val manager = WorkManager.getInstance(context)
        manager.cancelUniqueWork(UNIQUE_PERIODIC_WORK)
        manager.cancelUniqueWork(UNIQUE_FINISH_WORK)
    }

    companion object {
        const val UNIQUE_PERIODIC_WORK = "vault-background"
        const val UNIQUE_FINISH_WORK = "vault-sync-finish"
        const val KEY_KIND = "kind"
        const val KIND_FINISH = "finish"
        private const val PERIODIC_INTERVAL_MINUTES = 15L
    }
}

internal class VaultBackgroundRunner(
    private val withVault: suspend (suspend (VaultGraph) -> Unit) -> Unit,
    private val reachability: () -> Reachable,
    private val mapping: () -> ErrorMapping?,
    private val notifyExpiring: suspend () -> Unit,
    private val log: Log = Log.sync
) {
    @Suppress("TooGenericExceptionCaught")
    suspend fun run(kind: String?): ListenableWorker.Result = try {
        val completed = withTimeoutOrNull(WORK_BUDGET_MS) {
            withVault { graph ->
                val finish = kind == WorkManagerVaultWorkScheduler.KIND_FINISH
                val ready = graph.isHeadless || !graph.isFirstSyncPending.value
                if (finish && !graph.isHeadless) {
                    graph.sync.drain()
                } else if (ready && graph.filler != null && reachability() != Reachable.OFFLINE) {
                    graph.sync.syncNow()
                }
                if (!finish && graph.canContinue()) runPeriodic(graph)
            }
        }
        if (completed == null) {
            onExpiring()
            ListenableWorker.Result.retry()
        } else {
            ListenableWorker.Result.success()
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        val mapped = mapping()?.userFacing(error)
        if (mapped != null) log.notice("background vault work deferred", LogDetail.Code(mapped.code))
        ListenableWorker.Result.retry()
    }

    private suspend fun VaultGraph.canContinue(): Boolean {
        currentCoroutineContext().ensureActive()
        if (!app.isStarted || filler == null) return true
        return app.executor.run { app.authStartup.coreSession?.state() is AuthState.Registered }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun runPeriodic(graph: VaultGraph) {
        for ((_, task) in graph.backgroundTasks.snapshot()) {
            try {
                currentCoroutineContext().ensureActive()
                task(graph)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                val mapped = mapping()?.userFacing(error)
                if (mapped != null) {
                    log.error("a background task failed", LogDetail.Code(mapped.code))
                } else {
                    log.error("a background task failed")
                }
            }
        }
    }

    private companion object {
        const val WORK_BUDGET_MS = 8 * 60 * 1000L
    }

    suspend fun onExpiring() {
        notifyExpiring()
    }
}

class VaultBackgroundWorker private constructor(
    appContext: Context,
    params: WorkerParameters,
    private val runnerOverride: VaultBackgroundRunner?
) : CoroutineWorker(appContext, params) {
    constructor(appContext: Context, params: WorkerParameters) : this(appContext, params, null)

    internal companion object {
        internal fun createForTest(
            appContext: Context,
            params: WorkerParameters,
            runner: VaultBackgroundRunner
        ): VaultBackgroundWorker = VaultBackgroundWorker(appContext, params, runner)
    }

    override suspend fun doWork(): Result {
        val activeRunner = runnerOverride ?: defaultRunner()
        return try {
            activeRunner.run(inputData.getString(WorkManagerVaultWorkScheduler.KEY_KIND))
        } catch (cancelled: CancellationException) {
            withContext(NonCancellable) {
                activeRunner.onExpiring()
            }
            throw cancelled
        }
    }

    private fun defaultRunner(): VaultBackgroundRunner {
        val app = (applicationContext as? MemryApplication)?.graph
        return if (app == null) {
            VaultBackgroundRunner(
                withVault = {},
                reachability = { Reachable.OFFLINE },
                mapping = { null },
                notifyExpiring = {}
            )
        } else {
            VaultBackgroundRunner(
                withVault = { app.withBackgroundVault(work = it) },
                reachability = { app.reachability.current() },
                mapping = { app.errorMapping },
                notifyExpiring = {
                    val host = app.runtimeHost.await()
                    app.executor.run { host.onExpiring() }
                }
            )
        }
    }
}
