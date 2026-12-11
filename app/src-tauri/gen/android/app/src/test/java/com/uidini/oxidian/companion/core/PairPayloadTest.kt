package com.uidini.oxidian.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class PairPayloadTest {
    @Test
    fun readsTheAppLink() {
        val p = parsePairPayload("oxidian://pair?s=https%3A%2F%2Fsync.example.workers.dev%2F&v=home-vault&c=AbC_12-x&n=My%20Vault")
        assertEquals(PairPayload("https://sync.example.workers.dev", "home-vault", "AbC_12-x", "My Vault"), p)
    }

    @Test
    fun readsTheSameFieldsFromAnHttpsLink() {
        val p = parsePairPayload("  https://oxidian.example/pair?v=v1&c=code&s=http://192.168.1.5:8787  ")
        assertEquals("http://192.168.1.5:8787", p.server)
        assertEquals("v1", p.vaultId)
        assertEquals("code", p.code)
        assertNull(p.vaultName)
    }

    @Test
    fun refusesWhatIsntAPairingLink() {
        assertThrows(PairPayloadException::class.java) { parsePairPayload("hello") }
        assertThrows(PairPayloadException::class.java) { parsePairPayload("oxidian://other?s=https://a.b&v=v&c=c") }
        assertThrows(PairPayloadException::class.java) { parsePairPayload("mailto:someone@example.com") }
    }

    @Test
    fun refusesMissingOrMalformedFields() {
        assertThrows(PairPayloadException::class.java) { parsePairPayload("oxidian://pair?v=v&c=c") }
        assertThrows(PairPayloadException::class.java) { parsePairPayload("oxidian://pair?s=ftp%3A%2F%2Fa.b&v=v&c=c") }
        assertThrows(PairPayloadException::class.java) { parsePairPayload("oxidian://pair?s=https%3A%2F%2Fa.b&v=_private&c=c") }
        assertThrows(PairPayloadException::class.java) { parsePairPayload("oxidian://pair?s=https%3A%2F%2Fa.b&v=v&c=") }
        assertThrows(PairPayloadException::class.java) { parsePairPayload("oxidian://pair?s=https%3A%2F%2Fa.b&v=has%20space&c=c") }
    }

    @Test
    fun firstOfARepeatedParameterWins() {
        assertEquals("one", parsePairPayload("oxidian://pair?s=https%3A%2F%2Fa.b&v=one&v=two&c=c").vaultId)
    }
}
