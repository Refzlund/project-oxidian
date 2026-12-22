package com.uidini.oxidian.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The links the phone makes, built as the plugin and the protocol build them (vectors from JavaScript itself). */
class LinksTest {
    @Test
    fun theJoinPageIsJoinUrls() {
        // packages/protocol join.test.ts's vector.
        assertEquals("https://sync.example.com/join/home/AbCd1234efGH", joinPageUrl("https://sync.example.com", "home", "AbCd1234efGH"))
        // `encodeURIComponent("Fam ily/é~*()!'")`, as node prints it.
        assertEquals("Fam%20ily%2F%C3%A9~*()!'", encodeUriComponent("Fam ily/é~*()!'"))
    }

    @Test
    fun thePairingLinkIsThePluginsPhonePairLink() {
        // `"oxidian://pair?" + new URLSearchParams({s, v, c, n})`, as bun prints it.
        assertEquals(
            "oxidian://pair?s=https%3A%2F%2Fs.example&v=home&c=AbCd-12_34&n=Family+%26+friends+%C3%A9*%7E%28%29%21",
            phonePairLink("https://s.example/", "home", "AbCd-12_34", "Family & friends é*~()!"),
        )
    }

    @Test
    fun anotherPhoneScansThePairingLinkWhileAComputerGetsTheJoinPage() {
        val phone = madeLink("widget", "https://s.example", "home", "AbCd1234", "Family")
        assertEquals("https://s.example/join/home/AbCd1234", phone.getString("url"))
        assertTrue(phone.getString("qr").startsWith("oxidian://pair?s=https%3A%2F%2Fs.example&v=home&c=AbCd1234&n=Family"))
        // The app's own pairing reader takes what the QR code carries.
        val read = parsePairPayload(phone.getString("qr"))
        assertEquals(listOf("https://s.example", "home", "AbCd1234", "Family"), listOf(read.server, read.vaultId, read.code, read.vaultName))
        for (kind in listOf("device", "person")) {
            val link = madeLink(kind, "https://s.example", "home", "AbCd1234", "Family")
            assertEquals(link.getString("url"), link.getString("qr"))
        }
        assertFalse("folders are never part of a link", phone.toString().contains("folders"))
        assertEquals(setOf("device", "person", "widget"), LINK_KINDS)
    }
}
