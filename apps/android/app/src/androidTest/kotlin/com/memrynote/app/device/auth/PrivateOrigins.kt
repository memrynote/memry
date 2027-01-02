package com.memrynote.app.device.auth

import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.core.accountKeyVerifier
import java.net.InetAddress
import java.util.Base64
import java.util.UUID
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate

internal class PrivateOrigins : AutoCloseable {
    val accessToken: ByteArray
        get() {
            val claims = """{"sub":"fixture","device_id":"android","exp":4102444800}"""
            val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(claims.toByteArray())
            return "e30.$encoded.sig".toByteArray()
        }

    val instance = UUID.randomUUID().toString()
    private val generation = UUID.randomUUID().toString()
    private val certificate = HeldCertificate.Builder().addSubjectAlternativeName("127.0.0.1").build()
    private val tls = HandshakeCertificates.Builder().heldCertificate(certificate).build()
    private val trust = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
    private val client = OkHttpTransport.defaultClient().newBuilder()
        .sslSocketFactory(trust.sslSocketFactory(), trust.trustManager)
        .build()

    val first = server()
    val second = server()

    fun transport(origin: String) = OkHttpTransport(CoreEventEmitter { }, base = client, origin = origin)

    fun origin(server: MockWebServer) = "https://127.0.0.1:${server.port}"

    private fun server() = MockWebServer().apply {
        useHttps(tls.sslSocketFactory())
        start(InetAddress.getByName("127.0.0.1"), 0)
    }

    fun ownerAccess() {
        val access = """{"access":"self-hosted","userId":"fixture","encryptionKeyState":"configured"}"""
        val verifier = accountKeyVerifier(ByteArray(32) { 1 })
        val material = """{"kdfSalt":"c2FsdA==","keyVerifier":"$verifier","encryptionKeyState":"configured"}"""
        for (body in listOf(access, material)) {
            identity(first)
            first.enqueue(MockResponse.Builder().body(body).build())
        }
    }

    fun identity(server: MockWebServer) {
        val body = """{"origin":"${origin(server)}","instanceId":"$instance","generation":"$generation"}"""
        server.enqueue(MockResponse.Builder().body(body).build())
    }

    override fun close() {
        first.close()
        second.close()
    }
}
