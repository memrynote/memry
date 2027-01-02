package com.memrynote.app.features.auth

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.Log
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.core.AuthSession
import com.memrynote.core.AuthState
import com.memrynote.core.ConnectionException
import com.memrynote.core.ConnectionProposal
import com.memrynote.core.DeviceDescriptor
import com.memrynote.core.DeviceLink
import com.memrynote.core.HttpRequest
import com.memrynote.core.HttpResponse
import com.memrynote.core.PrivateOwnerSession
import com.memrynote.core.PrivateSessionStore
import com.memrynote.core.PrivateSyncConnection
import com.memrynote.core.ProbedServer
import com.memrynote.core.ServerIdentity
import com.memrynote.core.SocketHandle
import com.memrynote.core.SocketListener
import com.memrynote.core.SocketRequest
import com.memrynote.core.Transport
import com.memrynote.core.TransportException

class PrivateAccount internal constructor(
    val server: ServerIdentity,
    val session: AuthSession,
    val owner: PrivateOwnerSession,
    val deviceLink: DeviceLink,
    val state: AuthState
) {
    internal fun withState(current: AuthState) = PrivateAccount(server, session, owner, deviceLink, current)
}

// Only the core can propose or select an origin. Never retarget a live native transport.
internal class PrivateServer(
    private val executor: CoreExecutor,
    private val entries: PrivateSessionStore,
    private val transport: (String) -> OkHttpTransport,
    device: DeviceDescriptor
) {
    @Volatile
    private var destination: OkHttpTransport? = null

    private val connection = PrivateSyncConnection(
        object : Transport {
            override suspend fun send(request: HttpRequest): HttpResponse =
                destination?.send(request) ?: throw TransportException.Cancelled()

            override fun openSocket(request: SocketRequest, listener: SocketListener): SocketHandle =
                destination?.openSocket(request, listener) ?: throw TransportException.Cancelled()
        },
        object : PrivateSessionStore by entries {
            override fun write(entry: String, value: ByteArray) {
                // Order the fail-closed marker before Rust's first durable pin.
                if (entries.read(PRIVATE_MARKER) == null) entries.write(PRIVATE_MARKER, byteArrayOf(1))
                entries.write(entry, value)
            }
        },
        CLIENT_PLATFORM,
        device
    )

    suspend fun selection(): ServerIdentity? = executor.run {
        try {
            connection.selectedServer()
        } catch (missing: ConnectionException.MissingSelection) {
            if (entries.read(PRIVATE_MARKER) != null) throw missing
            null
        } catch (_: ConnectionException.Disconnected) {
            null
        }
    }

    suspend fun propose(input: String): ConnectionProposal = executor.run {
        connection.propose(input)
    }

    suspend fun cancel() = executor.run { connection.cancelProposal() }

    suspend fun probe(proposal: ConnectionProposal): ProbedServer {
        check(selection() == null)
        destination = transport(executor.run { proposal.origin() })
        return executor.await { connection.probe(proposal) }
    }

    suspend fun confirm(probe: ProbedServer, consoleId: String): PrivateAccount {
        val session = executor.await { connection.confirm(probe, consoleId) }
        return account(executor.run { probe.identity() }, session)
    }

    suspend fun restore(server: ServerIdentity): PrivateAccount? {
        destination = transport(server.origin)
        val session = try {
            executor.await { connection.restore() }
        } catch (_: ConnectionException.Unavailable) {
            Log.auth.notice("private server unavailable; keeping local edits offline")
            return null
        }
        return account(server, session)
    }

    private suspend fun account(server: ServerIdentity, session: AuthSession): PrivateAccount = executor.run {
        val owner = PrivateOwnerSession(session)
        PrivateAccount(server, session, owner, owner.deviceLink(), session.state())
    }

    suspend fun disconnect() = executor.await {
        connection.disconnect().also { destination = null }
    }

    suspend fun localDevice() = executor.run { connection.localDevice() }

    suspend fun rememberedVault(server: ServerIdentity): String? = executor.run {
        entries.read(vaultEntry(server))?.decodeToString(throwOnInvalidSequence = true)
    }

    suspend fun rememberVault(server: ServerIdentity, id: String) = executor.run {
        entries.write(vaultEntry(server), id.toByteArray())
    }

    companion object {
        private fun vaultEntry(server: ServerIdentity) = "android.vault/${server.origin}/${server.instanceId}"

        private const val PRIVATE_MARKER = "android.private-selection-required"
    }
}
