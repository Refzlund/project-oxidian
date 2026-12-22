package com.uidini.oxidian.companion.vault.guard

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a look at a vault's Oxidian leads to, and what is shown. */
class GuardDecisionsTest {
    private val whole = Look("main.js:1:1", "list:1:1", null, "0.7.0", Listed.YES, fixed = true)
    private val broken = Look("main.js:-", "list:1:1", "main.js is gone", null, Listed.YES, fixed = false)
    private val t0 = 1_000_000_000L

    private fun step(look: Look, waited: Long, inFront: Boolean = false, writable: Boolean = true, change: (FolderRecord) -> FolderRecord = { it }) =
        stepFor(change(FolderRecord(look, t0)), writable, t0 + waited, inFront)

    @Test
    fun `a broken Oxidian is repaired after two minutes, or one while the person is in the app`() {
        assertEquals(Step.WAIT, step(broken, 0))
        assertEquals(Step.WAIT, step(broken, 119_999))
        assertEquals(Step.REPAIR, step(broken, 120_000))
        assertEquals(Step.WAIT, step(broken, 59_999, inFront = true))
        assertEquals(Step.REPAIR, step(broken, 60_000, inFront = true))
    }

    @Test
    fun `an Oxidian the person uninstalled is never put back by itself`() {
        for (listed in listOf(Listed.NO, Listed.UNREADABLE)) {
            assertEquals(Step.ASK, step(broken.copy(listed = listed), SETTLE_MS))
            assertEquals(Step.ASK, step(broken.copy(listed = listed), 30L * 24 * 60 * 60_000))
            assertFalse(mayRepair(broken.copy(listed = listed), broken))
        }
        assertTrue(mayRepair(broken, broken))
    }

    @Test
    fun `nothing is written over an Oxidian that is whole, or that changed since`() {
        assertFalse(mayRepair(whole, broken))
        assertFalse(mayRepair(broken.copy(files = "main.js:5:9"), broken))
    }

    @Test
    fun `a folder the app may not write asks the person`() {
        assertEquals(Step.WAIT, step(broken, 0, writable = false))
        assertEquals(Step.ASK, step(broken, SETTLE_MS, writable = false))
    }

    @Test
    fun `a repair by itself waits after the last one, unless the clock was set back`() {
        assertEquals(Step.ASK, step(broken, SETTLE_MS) { it.copy(notBefore = t0 + SETTLE_MS + 1) })
        assertEquals(Step.REPAIR, step(broken, SETTLE_MS) { it.copy(notBefore = t0 + SETTLE_MS) })
        assertEquals(Step.REPAIR, step(broken, SETTLE_MS) { it.copy(notBefore = t0 + SETTLE_MS + AGAIN_MS + 1) })
    }

    @Test
    fun `a whole Oxidian is copied once, and only when it stayed unchanged`() {
        assertEquals(Step.WAIT, step(whole, 0))
        assertEquals(Step.COPY, step(whole, SETTLE_MS))
        assertEquals(Step.NOTHING, step(whole, SETTLE_MS) { it.copy(copied = whole.files) })
        assertEquals(Step.COPY, step(whole, SETTLE_MS) { it.copy(copied = "main.js:older") })
    }

    @Test
    fun `any change starts the wait again`() {
        val first = recorded(null, broken, t0)
        assertEquals(t0, recorded(first, broken, t0 + 5).since)
        assertEquals(t0 + 5, recorded(first, broken.copy(files = "main.js:7:7"), t0 + 5).since)
        assertEquals(t0 + 5, recorded(first, broken.copy(list = "list:2:2"), t0 + 5).since)
        // A clock set back can't make a first look old.
        assertEquals(t0 - 5, recorded(first, broken, t0 - 5).since)
    }

    @Test
    fun `a whole Oxidian clears the question and its closing`() {
        val asked = FolderRecord(broken, t0, help = true, hidden = true, tooOld = "0.7.0")
        assertTrue(recorded(asked, broken, t0 + 1).hidden)
        assertEquals(FolderRecord(whole, t0 + 1), recorded(asked, whole, t0 + 1))
    }

    @Test
    fun `an older Oxidian from another vault doesn't replace the copy`() {
        assertTrue(copyWanted(null, null, "a", "0.6.0"))
        assertTrue(copyWanted("a", "0.7.0", "a", "0.6.0"))
        assertTrue(copyWanted("a", "0.7.0", "b", "0.7.0"))
        assertFalse(copyWanted("a", "0.7.0", "b", "0.6.3"))
    }

    @Test
    fun `the picked folder is the vault's when it is the same place`() {
        val storage = "com.android.externalstorage.documents"
        assertTrue(sameFolder(storage, "primary:Vault", storage, "primary:Vault"))
        assertTrue(sameFolder(storage, "home:Family", storage, "primary:Documents/Family"))
        assertFalse(sameFolder(storage, "primary:", storage, "primary:Vault"))
        assertFalse(sameFolder(storage, "primary:Other", storage, "primary:Vault"))
        assertFalse(sameFolder("cloud", "x", storage, "primary:Vault"))
    }

    @Test
    fun `what is shown`() {
        fun care(asking: Asking? = null, repaired: String? = null, here: Boolean = true, guarded: Boolean = false, hidden: Boolean = false) =
            careOf(asking, repaired, here, guarded, hidden)
        val asked = FolderRecord(broken, t0, help = true)
        assertEquals(Care("missing", "Vault", needsFolder = true, offer = false), care(asking = Asking("Vault", false, asked)))
        assertEquals(Care("missing", "Vault", needsFolder = false, offer = false, byItself = true), care(asking = Asking("Vault", true, asked), repaired = "Vault", guarded = true))
        // Only the person puts back what they took off the list.
        val off = asked.copy(look = broken.copy(listed = Listed.NO), tooOld = "0.7.0")
        assertEquals(Care("missing", "Vault", needsFolder = false, offer = false, tooOld = "0.7.0"), care(asking = Asking("Vault", true, off)))
        assertEquals(Care("repaired", "Vault", needsFolder = false, offer = false), care(repaired = "Vault", guarded = true))
        // A vault the app can't write (or even read): only the offer, once.
        assertEquals(Care(null, null, needsFolder = false, offer = true), care())
        assertFalse(care(hidden = true).offer)
        assertFalse(care(here = false).offer)
        assertFalse(care(guarded = true).offer)
    }

    @Test
    fun `a record survives being stored`() {
        val record = FolderRecord(broken, t0, "main.js:1:1", t0 + 9, help = true, hidden = true, tooOld = "0.7.0")
        assertEquals(record, FolderRecord.fromStored(record.toStored()))
        assertEquals(FolderRecord(whole, t0), FolderRecord.fromStored(FolderRecord(whole, t0).toStored()))
        assertEquals(null, FolderRecord.fromStored(null))
        val elsewhere = FolderRecord(whole.copy(folder = "oxidian-main"), t0)
        assertEquals(elsewhere, FolderRecord.fromStored(elsewhere.toStored()))
        // One that doesn't say whether the fix is there is looked at anew.
        assertEquals(null, FolderRecord.fromStored(elsewhere.toStored().apply { remove("fixed") }))
    }
}
