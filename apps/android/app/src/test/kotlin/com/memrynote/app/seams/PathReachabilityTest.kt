package com.memrynote.app.seams

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.core.ReachabilityObserver
import com.memrynote.core.Reachable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PathReachabilityTest {
    private class FakeNetworkPathSource(var initial: ObservedPath?) : NetworkPathSource {
        var started = false
        var cancelled = false
        private var sink: ((ObservedPath?) -> Unit)? = null

        override fun current(): ObservedPath? = initial

        override fun start(sink: (ObservedPath?) -> Unit) {
            started = true
            this.sink = sink
        }

        override fun cancel() {
            cancelled = true
            sink = null
        }

        fun emit(path: ObservedPath?) {
            sink?.invoke(path)
        }
    }

    @Test
    fun classifiesAllPlatformPathShapes() {
        // No network
        assertEquals(Reachable.OFFLINE, PathReachability.classify(null))
        // No internet capability
        assertEquals(
            Reachable.OFFLINE,
            PathReachability.classify(
                ObservedPath(hasInternet = false, isMetered = false, hasUnmeteredTransport = true)
            )
        )
        // Unmetered Wi-Fi
        assertEquals(
            Reachable.WIFI,
            PathReachability.classify(
                ObservedPath(hasInternet = true, isMetered = false, hasUnmeteredTransport = true)
            )
        )
        // Metered Wi-Fi (hotspot or user-marked metered)
        assertEquals(
            Reachable.CELLULAR,
            PathReachability.classify(
                ObservedPath(hasInternet = true, isMetered = true, hasUnmeteredTransport = true)
            )
        )
        // Cellular
        assertEquals(
            Reachable.CELLULAR,
            PathReachability.classify(
                ObservedPath(hasInternet = true, isMetered = true, hasUnmeteredTransport = false)
            )
        )
        // Ethernet (unmetered transport)
        assertEquals(
            Reachable.WIFI,
            PathReachability.classify(
                ObservedPath(hasInternet = true, isMetered = false, hasUnmeteredTransport = true)
            )
        )
        // VPN with no recognised underlying transport -> UNKNOWN_PATH (CELLULAR), never OFFLINE
        assertEquals(
            PathReachability.UNKNOWN_PATH,
            PathReachability.classify(
                ObservedPath(hasInternet = true, isMetered = false, hasUnmeteredTransport = false)
            )
        )
        // Temporarily unmetered cellular (no Wi-Fi/Ethernet transport) -> UNKNOWN_PATH (CELLULAR)
        assertEquals(
            Reachable.CELLULAR,
            PathReachability.classify(
                ObservedPath(hasInternet = true, isMetered = false, hasUnmeteredTransport = false)
            )
        )
    }

    @Test
    fun seedsFromCurrentStartsInConstructorAndObserveIsSilentAndReplacesPrior() {
        val wifi = ObservedPath(hasInternet = true, isMetered = false, hasUnmeteredTransport = true)
        val source = FakeNetworkPathSource(initial = wifi)
        val events = mutableListOf<CoreEvent>()
        val reachability =
            PathReachability(
                emitter = CoreEventEmitter { events.add(it) },
                source = source,
                log = Log.capturing { _, _ -> }
            )

        assertTrue(source.started)
        assertEquals(Reachable.WIFI, reachability.current())
        assertEquals(Reachable.WIFI, reachability.state.value)
        assertTrue(events.isEmpty())

        val firstReceived = mutableListOf<Reachable>()
        reachability.observe(
            object : ReachabilityObserver {
                override fun onChange(reachable: Reachable) {
                    firstReceived.add(reachable)
                }
            }
        )
        assertTrue(firstReceived.isEmpty())

        val secondReceived = mutableListOf<Reachable>()
        reachability.observe(
            object : ReachabilityObserver {
                override fun onChange(reachable: Reachable) {
                    secondReceived.add(reachable)
                }
            }
        )
        assertTrue(secondReceived.isEmpty())

        // Transition notifies only the second observer.
        source.emit(null)
        assertTrue(firstReceived.isEmpty())
        assertEquals(listOf(Reachable.OFFLINE), secondReceived)

        reachability.close()
        assertTrue(source.cancelled)
    }

    @Test
    fun deliversRealTransitionsOnceOutsideLockLogsLiterallyAndDropsDuplicates() {
        val source = FakeNetworkPathSource(initial = null)
        val events = mutableListOf<CoreEvent>()
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val reachability =
            PathReachability(
                emitter = CoreEventEmitter { events.add(it) },
                source = source,
                log = Log.capturing { level, line -> logs.add(level to line) }
            )

        assertEquals(Reachable.OFFLINE, reachability.current())

        val observed = mutableListOf<Reachable>()
        val observedCurrentInsideCallback = mutableListOf<Reachable>()
        reachability.observe(
            object : ReachabilityObserver {
                override fun onChange(reachable: Reachable) {
                    // Proves callback runs outside the internal lock (re-entering current() succeeds).
                    observedCurrentInsideCallback.add(reachability.current())
                    observed.add(reachable)
                }
            }
        )

        val wifi = ObservedPath(hasInternet = true, isMetered = false, hasUnmeteredTransport = true)
        val cellular = ObservedPath(hasInternet = true, isMetered = true, hasUnmeteredTransport = false)
        val meteredWifi = ObservedPath(hasInternet = true, isMetered = true, hasUnmeteredTransport = true)

        // Duplicate OFFLINE update is dropped.
        source.emit(null)
        assertTrue(observed.isEmpty())
        assertTrue(events.isEmpty())
        assertTrue(logs.isEmpty())

        // OFFLINE -> WIFI -> CELLULAR (duplicate meteredWifi dropped) -> OFFLINE.
        source.emit(wifi)
        source.emit(wifi)
        source.emit(cellular)
        source.emit(meteredWifi)
        source.emit(null)

        assertEquals(listOf(Reachable.WIFI, Reachable.CELLULAR, Reachable.OFFLINE), observed)
        assertEquals(observed, observedCurrentInsideCallback)
        assertEquals(Reachable.OFFLINE, reachability.state.value)
        assertEquals(
            listOf(
                CoreEvent(CoreEventTopic.REACHABILITY),
                CoreEvent(CoreEventTopic.REACHABILITY),
                CoreEvent(CoreEventTopic.REACHABILITY)
            ),
            events
        )
        assertEquals(
            listOf(
                LogLevel.NOTICE to "network path became unmetered",
                LogLevel.NOTICE to "network path became metered",
                LogLevel.NOTICE to "network path became offline"
            ),
            logs
        )
    }
}
