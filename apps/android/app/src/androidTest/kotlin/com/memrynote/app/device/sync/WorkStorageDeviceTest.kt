package com.memrynote.app.device.sync

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkManager
import com.memrynote.app.features.sync.WorkManagerVaultWorkScheduler
import java.io.File
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WorkStorageDeviceTest {
    @Test
    fun workManagerDatabaseLivesUnderNoBackupFilesDirLeavingDatabasesAndSharedPrefsEmpty() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scheduler = WorkManagerVaultWorkScheduler(context)
        val workManager = WorkManager.getInstance(context)

        try {
            scheduler.enqueuePeriodic()
            val infos =
                workManager
                    .getWorkInfosForUniqueWork(WorkManagerVaultWorkScheduler.UNIQUE_PERIODIC_WORK)
                    .get(WAIT_SECONDS, TimeUnit.SECONDS)
            assertTrue("expected enqueued periodic work info", infos.isNotEmpty())

            val workDb = File(context.noBackupFilesDir, "androidx.work.workdb")
            assertTrue(
                "expected WorkManager DB at ${workDb.path}",
                workDb.exists()
            )

            val dataDir = File(context.applicationInfo.dataDir)
            val databasesDir = File(dataDir, "databases")
            val sharedPrefsDir = File(dataDir, "shared_prefs")
            assertTrue(
                "expected databases/ empty, found ${databasesDir.list()?.toList()}",
                !databasesDir.exists() || databasesDir.list().isNullOrEmpty()
            )
            assertTrue(
                "expected shared_prefs/ empty, found ${sharedPrefsDir.list()?.toList()}",
                !sharedPrefsDir.exists() || sharedPrefsDir.list().isNullOrEmpty()
            )
        } finally {
            scheduler.cancelAll()
        }
    }

    companion object {
        private const val WAIT_SECONDS = 5L
    }
}
