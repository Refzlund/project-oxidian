package com.uidini.oxidian.companion.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/** The step-up signature's message and encoding (interface "1a+"). */
class StepUpKeyTest {
    @Test
    fun theMessageIsTheInterfacesExactly() {
        assertEquals("oxidian/step-up/v1/family/d_9x/device/1765584000123", stepUpMessage("family", "d_9x", "device", 1_765_584_000_123))
        assertEquals("oxidian/step-up/v1/v/d/widget/0", stepUpMessage("v", "d", "widget", 0))
    }

    @Test
    fun base64UrlHasNoPaddingNorPlusOrSlash() {
        assertEquals("-__8", base64Url(byteArrayOf(0xfb.toByte(), 0xff.toByte(), 0xfc.toByte())))
        assertEquals("AQ", base64Url(byteArrayOf(1)))
    }

    @Test
    fun aDerSignatureBecomesRawRAndSThatAStandardVerifierAccepts() {
        val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val message = stepUpMessage("family", "d", "device", 1).toByteArray()
        // Many signatures, so r or s with a leading zero byte (shorter DER integers) and with a sign byte both occur.
        repeat(64) {
            val der = Signature.getInstance("SHA256withECDSA").apply { initSign(keys.private); update(message) }.sign()
            val raw = p1363(der)
            assertEquals(64, raw.size)
            val verifier = Signature.getInstance("SHA256withECDSAinP1363Format").apply { initVerify(keys.public); update(message) }
            assertTrue(verifier.verify(raw))
        }
        assertFalse(
            "another message fails",
            Signature.getInstance("SHA256withECDSAinP1363Format").apply { initVerify(keys.public); update("x".toByteArray()) }
                .verify(p1363(Signature.getInstance("SHA256withECDSA").apply { initSign(keys.private); update(message) }.sign())),
        )
    }

    @Test
    fun aRegistrationBelongsToOneDeviceSoPairingAgainRegistersAFreshKey() {
        val registered = JSONObject().put("deviceId", "d1").put("registered", true)
        assertTrue(registeredIn(registered, "d1"))
        assertEquals(true, supportIn(registered, "d1"))
        // Paired again (after a dead key, or a conflict): a new device id, so the registration is due again.
        assertFalse(registeredIn(registered, "d2"))
        assertNull(supportIn(registered, "d2"))
        assertTrue(registrationDue(registered, "d2", now = 0))
        assertFalse(registrationDue(registered, "d1", now = 0))
        // `forget` deletes the record with the key: nothing recorded is due too.
        assertTrue(registrationDue(null, "d1", now = 0))
        assertFalse(registeredIn(null, "d1"))
    }

    @Test
    fun anOlderServerIsAskedAgainOnlyAfterADay() {
        val older = JSONObject().put("deviceId", "d1").put("unsupported", true).put("at", 1_000L)
        assertEquals(false, supportIn(older, "d1"))
        assertFalse("every process start would ask", registrationDue(older, "d1", now = 1_000L + 3_600_000))
        assertTrue(registrationDue(older, "d1", now = 1_000L + 24 * 3_600_000))
        assertTrue("another device: not known", registrationDue(older, "d2", now = 1_000L))
    }

    @Test
    fun shortIntegersArePaddedAndJunkIsRefused() {
        // SEQUENCE { INTEGER 1, INTEGER 0x0080 (a sign byte before a high bit) }
        val der = byteArrayOf(0x30, 7, 0x02, 1, 1, 0x02, 2, 0x00, 0x80.toByte())
        val raw = p1363(der)
        assertArrayEquals(ByteArray(31) + byteArrayOf(1) + ByteArray(31) + byteArrayOf(0x80.toByte()), raw)
        assertThrows(IllegalArgumentException::class.java) { p1363(byteArrayOf(0x31, 0)) }
    }

    @Test
    fun aRegisteredKeyThatIsGoneOrReplacedIsLostAndNeverRemadeSilently() {
        val registered = JSONObject().put("deviceId", "d1").put("registered", true).put("publicKey", "spkiA")
        assertEquals(KeyState.READY, keyState(registered, "d1", "spkiA"))
        // Android deleted it (the screen lock was removed): not made again, or the server would refuse its signatures.
        assertEquals(KeyState.LOST, keyState(registered, "d1", null))
        // Another key under the alias (made by a race, or after the old one went): lost too.
        assertEquals(KeyState.LOST, keyState(registered, "d1", "spkiB"))
        // Nothing registered for this device (never, a pairing since replaced, or after `forget`): made, or used as it is.
        assertEquals(KeyState.MAKE, keyState(null, "d1", null))
        assertEquals(KeyState.MAKE, keyState(registered, "d2", null))
        assertEquals(KeyState.READY, keyState(null, "d1", "spkiB"))
        val older = JSONObject().put("deviceId", "d1").put("unsupported", true).put("at", 1L)
        assertEquals(KeyState.MAKE, keyState(older, "d1", null))
        // A record from before the public key was kept: the key present is taken; a missing one is lost all the same.
        val legacy = JSONObject().put("deviceId", "d1").put("registered", true)
        assertEquals(KeyState.READY, keyState(legacy, "d1", "spkiA"))
        assertEquals(KeyState.LOST, keyState(legacy, "d1", null))
    }

    @Test
    fun aConflictIsRememberedSoItIsNotSentAtEveryStart() {
        val conflict = JSONObject().put("deviceId", "d1").put("conflict", true).put("at", 1_000L)
        assertTrue(conflictIn(conflict, "d1"))
        assertFalse("not even a day later: only pairing again helps", registrationDue(conflict, "d1", now = 1_000L + 48 * 3_600_000))
        assertEquals("the server takes step-up keys", true, supportIn(conflict, "d1"))
        // Paired again: a new device id, due again.
        assertFalse(conflictIn(conflict, "d2"))
        assertTrue(registrationDue(conflict, "d2", now = 1_000L))
    }
}
