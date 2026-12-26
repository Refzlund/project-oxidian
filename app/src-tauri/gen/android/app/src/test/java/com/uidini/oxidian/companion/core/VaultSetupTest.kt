package com.uidini.oxidian.companion.core

import com.uidini.oxidian.companion.vault.VaultGone
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the start screen offers (`VaultSetup.state`), how joining treats a pairing (`joinPlan`), and the stored record. */
class VaultSetupTest {
    private val now = 1_000_000L
    private val sealed = JSONObject().put("iv", "aXY=").put("data", "ZGF0YQ==")
    private val pending = PendingVault("https://sync.example.com", "home", "Family", "Arthur", now + 60_000, sealed)
    private val installed = InstalledVault("Family", "Documents/Family", "/storage/emulated/0/Documents/Family", "https://sync.example.com", "home", now - 5)

    @Test
    fun theStartScreenOffersInstallWhileACodeIsKeptThenObsidian() {
        val nothing = VaultSetup()
        assertEquals("none", nothing.state(now))

        // A join link redeemed: Install the vault on this phone.
        val joined = nothing.keeping(pending)
        assertEquals("ready", joined.state(now))

        // The code ran out before anything was installed.
        assertEquals("expired", joined.state(pending.expires))
        assertEquals("expired", joined.codeSpent(now).state(now))
        assertEquals("none", joined.codeSpent(now).withoutCode().state(now))

        // Installed: the code is dropped (it is in the vault now), and the screen offers Obsidian.
        val done = joined.installedAt(installed)
        assertNull(done.pending)
        assertEquals("installed", done.state(now))
        assertEquals("installed", done.state(now + 10 * 86_400_000L))

        // A new join link's code wins over an installed vault; once it runs out, the installed vault shows again.
        val again = done.keeping(pending)
        assertEquals("ready", again.state(now))
        assertEquals("installed", again.state(pending.expires + 1))
    }

    /** Obsidian on Android opens a vault by its folder's name on this phone, whatever the vault is called elsewhere. */
    @Test
    fun theVaultsNameInObsidianIsItsFoldersNameHere() {
        val linked = LinkedVault("content://com.android.externalstorage.documents/tree/primary%3ANotes", "primary:Notes", "Notes", "Notes", now)
        assertEquals("Paired", VaultSetup().nameInObsidian(VaultGone(), "Paired"))
        assertEquals(installed.folder, VaultSetup(installed = installed, linked = linked).nameInObsidian(VaultGone(), "Paired"))
        assertEquals("Notes", VaultSetup(linked = linked).nameInObsidian(VaultGone(), "Paired"))
        assertEquals("Notes", VaultSetup(installed = installed, linked = linked).nameInObsidian(VaultGone(installed = true), "Paired"))
        // Unlinked, its folder is still what Obsidian has open.
        val notes = installed.copy(folder = "Notes")
        val unlinked = VaultSetup(linked = linked).withoutVault(notes)
        assertEquals("Notes", unlinked.nameInObsidian(VaultGone(), "Paired", unlinked.forgottenOf(installed.server, installed.vault)))
        // Paired with another vault since: that folder says nothing about it.
        assertNull(unlinked.forgottenOf(installed.server, "another"))
        assertNull(unlinked.forgottenOf("https://elsewhere.example", installed.vault))
    }

    /** An install to the old folder's place: until it is done, no vault counts as installed. */
    @Test
    fun aNewInstallDropsOnlyTheFoldersTheVaultIsGoneFrom() {
        val linked = LinkedVault("content://com.android.externalstorage.documents/tree/primary%3ANotes", "primary:Notes", "Notes", "Notes", now)
        val both = VaultSetup(pending, installed, linked)
        assertEquals(both, both.withoutGone(VaultGone()))
        assertEquals(VaultSetup(pending, null, linked, installed), both.withoutGone(VaultGone(installed = true)))
        val notes = installed.copy(folder = "Notes")
        assertEquals(VaultSetup(pending, installed, null, notes), both.withoutGone(VaultGone(linked = true), notes))
        assertEquals(VaultSetup(pending, null, linked, installed), both.withoutGone(VaultGone(installed = true), notes))
        assertEquals("none", VaultSetup(installed = installed, linked = linked).withoutGone(VaultGone(installed = true, linked = true)).state(now))
    }

    /** Obsidian keeps knowing the unlinked folder, so the app remembers which it was until it has another. */
    @Test
    fun theUnlinkedFolderIsRememberedUntilAnotherIsInstalledOrLinked() {
        val linked = LinkedVault("content://com.android.externalstorage.documents/tree/primary%3ANotes", "primary:Notes", "Notes", "Notes", now)
        val unlinked = VaultSetup(installed = installed).withoutVault()
        assertEquals(installed, unlinked.forgotten)
        assertEquals(unlinked, VaultSetup.fromStored(JSONObject(unlinked.toStored().toString())))
        assertEquals(installed, unlinked.withoutVault().forgotten)
        // Unpairing and pairing again doesn't make Obsidian forget it.
        assertEquals(installed, unlinked.afterForget().forgotten)
        assertNull(unlinked.installedAt(installed).forgotten)
        assertNull(unlinked.linking(linked).forgotten)
        assertEquals("Notes", VaultSetup(linked = linked).withoutVault(installed.copy(folder = "Notes")).forgotten?.folder)
    }

    @Test
    fun forgettingThePairingDropsTheCodeButKeepsWhereTheVaultIs() {
        assertEquals(VaultSetup(), VaultSetup(pending = pending).afterForget())
        assertEquals(VaultSetup(installed = installed), VaultSetup(pending, installed).afterForget())
    }

    /** The folder note texts are read from (VaultLink.kt) was trusted for the pairing: forgetting it drops the link. */
    @Test
    fun theLinkedFolderSurvivesInstallingButNotForgettingThePairing() {
        val linked = LinkedVault("content://com.android.externalstorage.documents/tree/primary%3ADocuments", "primary:Documents/Family", "Family", "Documents/Family", now)
        val setup = VaultSetup(installed = installed).linking(linked)
        assertEquals(linked, setup.keeping(pending).installedAt(installed).linked)
        assertNull(setup.afterForget().linked)
        assertEquals(installed, setup.afterForget().installed)
        assertNull(setup.linking(null).linked)
    }

    /** The person deleted the vault's folder: nothing is installed any more, and it says where the vault was. */
    @Test
    fun aVaultGoneFromItsFolderIsNotInstalled() {
        val setup = VaultSetup(installed = installed)
        val gone = setup.toJson(now, true, gone = VaultGone(installed = true))
        assertEquals("none", gone.getString("state"))
        assertTrue(gone.isNull("installed"))
        assertEquals("Documents/Family", gone.getString("gone"))
        // A code from a join link still counts.
        assertEquals("ready", setup.keeping(pending).toJson(now, true, gone = VaultGone(installed = true)).getString("state"))
        val here = setup.toJson(now, true)
        assertEquals("installed", here.getString("state"))
        assertTrue(here.isNull("gone"))

        // The linked folder too: it can't be read, whatever the last look at it said.
        val linked = LinkedVault("content://x", "primary:Documents/Family", "Family", "Documents/Family", now)
        val both = setup.linking(linked).toJson(now, true, LinkState.LINKED, VaultGone(installed = true, linked = true))
        assertEquals("lost", both.getJSONObject("link").getString("state"))
        assertEquals("Documents/Family", both.getString("gone"))
    }

    @Test
    fun unlinkingForgetsTheVaultWhollyButKeepsACode() {
        val linked = LinkedVault("content://x", "primary:Documents/Family", "Family", "Documents/Family", now)
        val left = VaultSetup(pending, installed, linked).withoutVault()
        assertEquals(VaultSetup(pending = pending, forgotten = installed), left)
        assertEquals("none", VaultSetup(installed = installed, linked = linked).withoutVault().state(now))
    }

    @Test
    fun codeSpentNeverMovesExpiryLater() {
        val spent = VaultSetup(pending.copy(expires = now - 10)).codeSpent(now)
        assertEquals(now - 10, spent.pending!!.expires)
    }

    @Test
    fun theStoredRecordReadsBackAndTheContractNeverHoldsTheCode() {
        val setup = VaultSetup(pending, installed)
        val back = VaultSetup.fromStored(JSONObject(setup.toStored().toString()))
        assertEquals(installed, back.installed)
        // (A JSONObject equals only itself, so the sealed code is compared by its contents.)
        assertEquals(pending, back.pending!!.copy(sealedCode = sealed))
        assertEquals(plain(sealed), plain(back.pending!!.sealedCode))

        val contract = setup.toJson(now, obsidian = true)
        assertEquals("ready", contract.getString("state"))
        assertEquals("Family", contract.getString("vaultName"))
        assertEquals("Arthur", contract.getString("by"))
        assertEquals(pending.expires, contract.getLong("expires"))
        assertEquals("Documents/Family", contract.getJSONObject("installed").getString("location"))
        assertTrue(contract.getBoolean("obsidian"))
        assertFalse(contract.toString().contains("ZGF0YQ"))
        assertFalse(contract.toString().contains("aXY="))
        assertTrue("no folder linked", contract.isNull("link"))
    }

    @Test
    fun theLinkedFolderReadsBackAndTheContractSaysWhetherItCanBeReadNow() {
        val linked = LinkedVault("content://x/tree/primary%3ADocuments%2FFamily", "primary:Documents/Family", "Family", "Documents/Family", now)
        val setup = VaultSetup(installed = installed, linked = linked)
        assertEquals(setup, VaultSetup.fromStored(JSONObject(setup.toStored().toString())))
        val link = setup.toJson(now, obsidian = true, link = LinkState.OTHER).getJSONObject("link")
        assertEquals("other", link.getString("state"))
        assertEquals("Family", link.getString("folder"))
        assertEquals("Documents/Family", link.getString("location"))
        // Not looked at yet: it can't vouch, so it reads as waiting.
        assertEquals("waiting", setup.toJson(now, obsidian = true).getJSONObject("link").getString("state"))
        // The tree (a permission's address) never crosses to the webview.
        assertFalse(setup.toJson(now, true, LinkState.LINKED).toString().contains("content://"))
        // An incomplete stored link reads as none.
        assertNull(VaultSetup.fromStored(JSONObject().put("linked", JSONObject().put("tree", "content://x"))).linked)
    }

    @Test
    fun aMissingOrBrokenRecordReadsAsNothing() {
        assertEquals(VaultSetup(), VaultSetup.fromStored(null))
        assertEquals(VaultSetup(), VaultSetup.fromStored(JSONObject("""{"pending":{"server":"x"},"installed":{}}""")))
        assertEquals("none", VaultSetup.fromStored(JSONObject("{}")).toJson(now, false).getString("state"))
        assertTrue(VaultSetup().toJson(now, false).isNull("installed"))
    }

    // ── joinPlan ──

    private val link = JoinLink("https://sync.example.com", "home", "AbCd1234efGH", "Family")

    /** A device link for Basia (id `p1`), as a server since e8c401f describes it: with her id. */
    private val deviceForBasia = JoinInfo("device", "Basia", "p1", "Arthur", "Family", now + 60_000)

    /** The same link as an older server describes it: her name only. */
    private val deviceForBasiaByName = deviceForBasia.copy(personId = null)

    private fun paired(server: String = "https://sync.example.com", vault: String = "home", person: String = "Basia", personId: String = "p1") =
        Pairing(server, vault, "Family", "d1", personId, person, "Pixel")

    @Test
    fun anUnpairedAppPairs() {
        assertEquals(JoinPlan.PAIR, joinPlan(null, link, deviceForBasia))
    }

    @Test
    fun aLinkForTheSamePersonInTheSameVaultKeepsThePairing() {
        assertEquals(JoinPlan.KEEP, joinPlan(paired(), link, deviceForBasia))
        // The stored server may be written differently (a trailing slash, capitals) and still be the same one.
        assertEquals(JoinPlan.KEEP, joinPlan(paired(server = "https://Sync.Example.com/"), link, deviceForBasia))
    }

    @Test
    fun theSamePersonIsJudgedByIdNotByName() {
        // Two people of one vault called Basia: a link for the other one replaces the pairing (asked first).
        assertEquals(JoinPlan.REPLACE, joinPlan(paired(), link, deviceForBasia.copy(personId = "p2")))
        // Basia renamed since this phone paired is still Basia.
        assertEquals(JoinPlan.KEEP, joinPlan(paired(), link, deviceForBasia.copy(personName = "Basia K.")))
        // A pairing that never learned its person's id can't be matched by id.
        assertEquals(JoinPlan.REPLACE, joinPlan(paired(personId = ""), link, deviceForBasia))
    }

    @Test
    fun anOlderServerWithoutIdsIsJudgedByName() {
        assertEquals(JoinPlan.KEEP, joinPlan(paired(), link, deviceForBasiaByName))
        assertEquals(JoinPlan.REPLACE, joinPlan(paired(person = "Carl"), link, deviceForBasiaByName))
        // A pairing from a server that never said the person's name can't be matched either.
        assertEquals(JoinPlan.REPLACE, joinPlan(paired(person = ""), link, deviceForBasiaByName.copy(personName = "")))
    }

    @Test
    fun anythingElseReplacesThePairingOnlyWhenAsked() {
        assertEquals(JoinPlan.REPLACE, joinPlan(paired(vault = "other"), link, deviceForBasia))
        assertEquals(JoinPlan.REPLACE, joinPlan(paired(server = "https://other.example.com"), link, deviceForBasia))
        // A link for someone new makes a new person, even in the same vault.
        assertEquals(JoinPlan.REPLACE, joinPlan(paired(), link, JoinInfo("person", null, null, "Arthur", "Family", now)))
    }

    @Test
    fun joinInfoIsReadFromTheServersAnswer() {
        assertEquals(deviceForBasia, JoinInfo.fromJson(JSONObject("""{"kind":"device","personName":"Basia","personId":"p1","by":"Arthur","vaultName":"Family","expires":${now + 60_000}}""")))
        assertEquals(deviceForBasiaByName, JoinInfo.fromJson(JSONObject("""{"kind":"device","personName":"Basia","by":"Arthur","vaultName":"Family","expires":${now + 60_000}}""")))
        assertNull(JoinInfo.fromJson(JSONObject("""{"kind":"device","personName":"Basia","personId":"","by":"Arthur","vaultName":"Family","expires":5}"""))!!.personId)
        assertEquals("p1", deviceForBasia.toJson().getString("personId"))
        val person = JoinInfo.fromJson(JSONObject("""{"kind":"person","by":"Arthur","vaultName":"","expires":5}"""))!!
        assertNull(person.personName)
        assertNull(person.personId)
        assertEquals("Vault", person.vaultName)
        assertFalse(person.toJson().has("personName"))
        assertFalse(person.toJson().has("personId"))
        assertNull(JoinInfo.fromJson(JSONObject("""{"kind":"widget","by":"Arthur","vaultName":"Family","expires":5}""")))
        assertNull(JoinInfo.fromJson(JSONObject("""{"kind":"device","by":"Arthur","vaultName":"Family"}""")))
    }
}
