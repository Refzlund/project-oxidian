package com.uidini.oxidian.companion.core

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Base64

/**
 * Sign-in must match the server byte for byte. The vector was made by packages/protocol itself
 * (`sessionChallenge`, signed with node:crypto's Ed25519 and checked with the protocol's `verifyEd25519`):
 *
 *   bun -e 'import { sessionChallenge } from "./src/auth"; …'   (run in packages/protocol, 2026-12-11)
 */
class SessionTest {
    private val seed = Base64.getDecoder().decode("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=")

    @Test
    fun challengeBytesMatchTheProtocolPackage() {
        val bytes = sessionChallenge("my-vault_1", "dEv-9_x", 1765400000123L)
        val hex = bytes.joinToString("") { "%02x".format(it) }
        assertEquals(
            "6f78696469616e2f73657373696f6e2f76312f6d792d7661756c745f312f6445762d395f782f31373635343030303030313233",
            hex,
        )
    }

    @Test
    fun publicKeyIsTheRawKeyInStandardBase64() {
        assertEquals("ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=", DeviceKey(seed).publicKeyBase64)
    }

    @Test
    fun signatureMatchesWebCryptoEd25519() {
        val signature = DeviceKey(seed).sign(sessionChallenge("my-vault_1", "dEv-9_x", 1765400000123L))
        assertEquals("JFLwNicGeb9PGdwuYmYFngo2fz42wU5P1nr5FdhwOn3MtqmzI5MYW5u+vZD36J/C/tcTCMLyxjA0mgLV5A2pBw==", signature)
    }

    @Test
    fun generatedKeysDiffer() {
        val a = DeviceKey.generate().publicKeyBase64
        val b = DeviceKey.generate().publicKeyBase64
        assert(a != b)
        assertEquals(32, Base64.getDecoder().decode(a).size)
    }
}
