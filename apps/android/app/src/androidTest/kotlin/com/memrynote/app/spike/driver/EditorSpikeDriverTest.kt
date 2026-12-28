package com.memrynote.app.spike.driver

import android.os.Build
import android.os.SystemClock
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.spike.editor.EditorSpikeActivity
import com.memrynote.app.spike.editor.SpikeCandidate
import com.memrynote.app.spike.editor.SpikeGate
import java.io.File
import org.junit.Assume
import org.junit.Test

/**
 * Interactive driver host used to launch the non-exported [EditorSpikeActivity] on user-build
 * emulators (such as Google Play API 37) for real Gboard, dumpsys gfxinfo/meminfo, and TalkBack
 * sessions. Excluded from both `pnpm android:ui` (`notPackage=com.memrynote.app.spike`) and
 * `pnpm android:spike:editor` (`package=com.memrynote.app.spike.editor`).
 */
class EditorSpikeDriverTest {
    @Test
    fun launchAndHold() {
        val args = InstrumentationRegistry.getArguments()
        Assume.assumeTrue(
            "Pass -e memrySpikeDriver 1 to launch interactive spike driver",
            args.getString("memrySpikeDriver") == "1"
        )
        val candidate = SpikeCandidate.fromExtra(args.getString("candidate"), args.getString("variant"))
        val blocks = args.getString("blocks")?.toIntOrNull() ?: DEFAULT_BLOCKS
        val scenario = args.getString("scenario")
        val caseLabel = args.getString("case") ?: "driver"
        val restyleOnEdit = args.getString("restyleOnEdit") == "1"
        val holdSeconds = args.getString("holdSeconds")?.toLongOrNull() ?: DEFAULT_HOLD_SECONDS
        val logFile = args.getString("logFile")

        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val evidenceRoot = File(context.getExternalFilesDir("spike-evidence"), ".").apply { mkdirs() }
        val stopFile = File(evidenceRoot, ".driver-stop").apply { delete() }
        val dumpFile = File(evidenceRoot, ".driver-dump").apply { delete() }

        ActivityScenario.launch<EditorSpikeActivity>(
            SpikeGate.spikeIntent(
                candidate = candidate,
                blocks = blocks,
                scenario = scenario,
                caseLabel = caseLabel,
                restyleOnEdit = restyleOnEdit
            )
        ).use { scenarioHandle ->
            var activityRef: EditorSpikeActivity? = null
            scenarioHandle.onActivity { activityRef = it }
            val activity = requireNotNull(activityRef)
            val deadline = SystemClock.uptimeMillis() + holdSeconds * MILLIS_PER_SECOND
            while (SystemClock.uptimeMillis() < deadline && !stopFile.exists()) {
                if (dumpFile.exists()) {
                    val targetName = dumpFile.readText().trim().ifEmpty { logFile ?: "driver.log" }
                    dumpFile.delete()
                    writeSessionLog(activity, targetName)
                }
                SystemClock.sleep(POLL_MS)
            }
            if (!logFile.isNullOrBlank()) {
                writeSessionLog(activity, logFile)
            }
            stopFile.delete()
        }
    }

    private fun writeSessionLog(activity: EditorSpikeActivity, relativePath: String) {
        val text =
            buildString {
                appendLine(
                    "# candidate=${activity.candidate.bannerLabel} api=${Build.VERSION.SDK_INT} " +
                        "case=${activity.caseLabel}"
                )
                appendLine("## emitted")
                append(activity.registry.eventLog.formatEmittedLog())
                appendLine("## proposed")
                append(activity.registry.eventLog.formatProposedLog())
            }
        SpikeGate.writeEvidence(relativePath, text)
    }

    companion object {
        private const val DEFAULT_BLOCKS = 2000
        private const val DEFAULT_HOLD_SECONDS = 90L
        private const val MILLIS_PER_SECOND = 1000L
        private const val POLL_MS = 250L
    }
}
