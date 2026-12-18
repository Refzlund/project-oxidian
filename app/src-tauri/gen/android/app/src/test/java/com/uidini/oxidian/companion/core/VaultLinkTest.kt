package com.uidini.oxidian.companion.core

import com.uidini.oxidian.calendar.DEFAULT_NAMES
import com.uidini.oxidian.calendar.Field
import com.uidini.oxidian.calendar.propertyNames
import com.uidini.oxidian.calendar.viewSubscription
import com.uidini.oxidian.companion.vault.VaultText
import com.uidini.oxidian.companion.vault.textHash
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Reading note texts from the vault on the phone (VaultLink.kt): which folder is trusted, what is asked without
 * texts while linked and with them again after, which texts are kept, and when the server's is fetched instead.
 */
class VaultLinkTest {
    private val pairing = Pairing("https://sync.example.com", "home", "Family", "d1", "p1", "Basia", "Pixel")

    private fun marker(server: String = "https://sync.example.com", vault: String = "home", person: String? = "p1") =
        JSONObject().put("server", server).put("vault", vault).also { if (person != null) it.put("person", person) }.toString()

    // ── The same-vault check ──

    @Test
    fun aFolderIsTrustedOnlyWhenOxidianThereSyncsThisVaultAsThisPerson() {
        assertEquals(LinkState.LINKED, markerVerdict(marker(), pairing))
        // The server as an origin, whatever its spelling.
        assertEquals(LinkState.LINKED, markerVerdict(marker(server = "HTTPS://Sync.Example.com/"), pairing))
        assertEquals(LinkState.OTHER, markerVerdict(marker(vault = "work"), pairing))
        assertEquals(LinkState.OTHER, markerVerdict(marker(server = "https://other.example.com"), pairing))
        // The same vault synced as someone else sees other notes, maybe at the same paths.
        assertEquals(LinkState.OTHER, markerVerdict(marker(person = "p2"), pairing))
        // A pairing from a server that named no person compares the vault only.
        assertEquals(LinkState.LINKED, markerVerdict(marker(person = "p2"), pairing.copy(personId = "")))
    }

    @Test
    fun aFolderWithoutAReadableMarkerVouchesForNothing() {
        // No marker: Oxidian there hasn't joined, or is too old to write one.
        assertEquals(LinkState.WAITING, markerVerdict(null, pairing))
        for (bad in listOf("", "not json", "[]", """{"vault":"home"}""", """{"server":"ftp://x","vault":"home"}""", """{"server":"https://sync.example.com","vault":""}""")) {
            assertEquals(bad, LinkState.WAITING, markerVerdict(bad, pairing))
        }
    }

    // ── What is asked while linked, and after ──

    @Test
    fun linkedTheCalendarAndItsViewsComeWithoutTextsAndUnlinkedWithThemAgain() {
        val linked = calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC", text = false)
        assertFalse(linked.has("text"))
        val unlinked = calendarSpec(listOf("Calendar"), DEFAULT_NAMES, "UTC")
        assertTrue(unlinked.getBoolean("text"))
        // A different question, so the next fetch registers the calendar again either way.
        assertFalse(sameSpec(linked, unlinked))

        val base = mapOf("views" to listOf(mapOf("type" to "oxidian-calendar", "name" to "Plans")))
        val sub = viewSubscription(base, "Plans", emptyMap(), null)!!
        assertFalse(viewSpec("C.base", "Plans", sub, main = true, zone = "UTC", text = false).has("text"))
        assertTrue(viewSpec("C.base", "Plans", sub, main = true, zone = "UTC").getBoolean("text"))
    }

    @Test
    fun theInkNotesComeWithTheirTextsAndNoProperties() {
        val spec = inkSpec(DEFAULT_NAMES, "Europe/Copenhagen")
        assertEquals(INK_SUB, spec.getString("id"))
        assertEquals("(Ink) && (Start >= today() - \"400d\")", spec.getString("filter"))
        assertTrue(spec.getBoolean("text"))
        assertFalse("the calendar's and views' items bring the properties", spec.has("props"))
        assertEquals("Europe/Copenhagen", spec.getString("zone"))

        // Every listed Ink and Start name counts.
        val names = propertyNames(mapOf(Field.INK to listOf("Handwriting", "Ink"), Field.START to listOf("Date", "Start")))
        assertEquals("(Handwriting || Ink) && (Date >= today() - \"400d\" || Start >= today() - \"400d\")", inkSpec(names, "UTC").getString("filter"))
        // Very long lists keep their ends, within the server's 4000 characters.
        val long = propertyNames(mapOf(Field.INK to (1..200).map { "Ink name $it" }))
        assertTrue(inkSpec(long, "UTC").getString("filter").length <= 4000)
    }

    @Test
    fun aRecordWhoseTextsAreInTheVaultIsFetchedWholeOnceTheVaultCantBeRead() {
        val now = 10_000_000L
        val record = SubscriptionChanges.wholeRecord(JSONObject().put("id", "n-x"), 7, JSONArray(), now, queueEmpty = true)
        assertEquals(7L, SubscriptionChanges.base(record, true, now))
        markDeduped(record.put("items", JSONArray().put(JSONObject().put("fileId", "a").put("path", "A.md").put(IN_VAULT_KEY, textHash("a")))))
        assertTrue(record.getBoolean(DEDUPED_KEY))
        // Linked: changes only, as before.
        assertEquals(7L, SubscriptionChanges.base(record, true, now, vaultReadable = true))
        // Unlinked, or the folder lost: the whole answer, which brings the texts back.
        assertNull(SubscriptionChanges.base(record, true, now, vaultReadable = false))
    }

    // ── Which texts are kept ──

    private fun item(id: String, path: String, text: String? = null, mtime: Long = 100) =
        JSONObject().put("fileId", id).put("path", path).put("mtime", mtime).put("props", JSONObject()).also { if (text != null) it.put("text", text) }

    @Test
    fun aTextTheVaultHoldsExactlyIsntKept() {
        val items = JSONArray()
            .put(item("same", "Lists/Groceries.md", "- [ ] milk\n"))
            .put(item("behind", "Lists/Todo.md", "- [x] call\n"))
            .put(item("missing", "Lists/New.md", "new"))
            .put(item("none", "Calendar/Ink/2026-12-18.md"))
        val vault = mapOf("Lists/Groceries.md" to "- [ ] milk\n", "Lists/Todo.md" to "- [ ] call\n")
        val out = dedupedItems(items, vault)
        val byId = (0 until out.length()).associate { out.getJSONObject(it).getString("fileId") to out.getJSONObject(it) }
        // The vault's copy is the same: read from there, while the vault's file still has that text's fingerprint.
        assertFalse(byId.getValue("same").has("text"))
        assertEquals(textHash("- [ ] milk\n"), byId.getValue("same").getString(IN_VAULT_KEY))
        // The vault hasn't caught up (a tick made elsewhere, or by this phone), or lacks the note: the server's is kept.
        assertEquals("- [x] call\n", byId.getValue("behind").getString("text"))
        assertFalse(byId.getValue("behind").has(IN_VAULT_KEY))
        assertEquals("new", byId.getValue("missing").getString("text"))
        // Nothing to compare.
        assertFalse(byId.getValue("none").has("text"))
        assertFalse(byId.getValue("none").has(IN_VAULT_KEY))
        // The items given aren't changed.
        assertEquals("- [ ] milk\n", items.getJSONObject(0).getString("text"))
        assertEquals(listOf("Lists/Groceries.md", "Lists/Todo.md", "Lists/New.md"), pathsWithText(items))
    }

    @Test
    fun aTextKeptBeforeTheVaultCaughtUpIsDroppedOnceItHas() {
        val kept = JSONArray().put(item("a", "A.md", "two"))
        val stillBehind = dedupedItems(kept, mapOf("A.md" to "one"))
        assertEquals("two", stillBehind.getJSONObject(0).getString("text"))
        val caughtUp = dedupedItems(stillBehind, mapOf("A.md" to "two"))
        assertFalse(caughtUp.getJSONObject(0).has("text"))
        // A record holding no vault texts any more says so, and is fetched by changes again whatever the vault.
        val record = JSONObject().put("items", stillBehind).put(DEDUPED_KEY, true)
        assertFalse(markDeduped(record).has(DEDUPED_KEY))
    }

    /**
     * A dropped text is the vault's only while the vault's file is still exactly that text: the phone's Oxidian turns
     * an "On demand" note into a placeholder of its properties, or deletes a "Not on this device" one, with no change
     * the server knows of.
     */
    @Test
    fun aDroppedTextIsReadFromTheVaultOnlyWhileTheVaultStillHoldsIt() {
        val text = "---\nInk: true\n---\n```oxidian-drawing\n{\"version\":1}\n```\n"
        val marked = dedupedItems(JSONArray().put(item("a", "Calendar/Ink/2026-12-18.md", text)), mapOf("Calendar/Ink/2026-12-18.md" to text)).getJSONObject(0)
        assertEquals(InVault.Same(text), inVault(marked, VaultText(text, 1)))
        // A placeholder (only the properties), a newer edit made in Obsidian here, a deleted file: fetched again.
        assertEquals(InVault.Changed, inVault(marked, VaultText("---\nInk: true\n---\n", 2)))
        assertEquals(InVault.Changed, inVault(marked, VaultText(text + "more", 3)))
        assertEquals(InVault.Changed, inVault(marked, null))
        // A text that wasn't dropped is the item's own business.
        assertEquals(InVault.NotMarked, inVault(item("b", "B.md", "own"), VaultText("own", 1)))
        assertEquals(InVault.NotMarked, inVault(item("c", "C.md"), null))
    }

    @Test
    fun linkingDropsTheCalendarsTextsButInkNotesUntilTheirOwnSubscriptionHasThem() {
        // A real clock: `full` 0 reads as a whole fetch more than a day ago.
        val now = 1_797_000_000_000L
        val record = SubscriptionChanges.wholeRecord(
            JSONObject().put("id", CALENDAR_SUB),
            3,
            JSONArray()
                .put(item("event", "Calendar/Dentist.md", "Bring the card"))
                .put(item("ink", "Calendar/Ink/2026-12-18.md", "ink data").put("props", JSONObject().put("Ink", true))),
            now,
            queueEmpty = true,
        )
        assertEquals("fetched whole just now: changes only, next", 3L, SubscriptionChanges.base(record, true, now))
        assertTrue(dropTexts(record) { it.getJSONObject("props").optBoolean("Ink") })
        // Due for a whole fetch: unlinked meanwhile, the next fetch brings the texts back rather than only changes.
        assertNull(SubscriptionChanges.base(record, true, now))
        val items = record.getJSONArray("items")
        assertFalse(items.getJSONObject(0).has("text"))
        assertEquals("ink data", items.getJSONObject(1).getString("text"))
        assertFalse("nothing more to drop", dropTexts(record) { it.getJSONObject("props").optBoolean("Ink") })
    }

    // ── When the server's text is fetched instead ──

    @Test
    fun theVaultsCopyOfAnEventIsShownOnlyWhenItHasABodyAndIsntBehindTheServer() {
        val body = "---\nStart: 2026-12-18\n---\nBring the card\n"
        // An event fetched without its text: the vault's copy must be no older than the server's version.
        val event = item("e", "Calendar/Dentist.md", mtime = 5_000)
        assertEquals(body, vaultCopyServing(event, VaultText(body, 5_000)))
        assertEquals(body, vaultCopyServing(event, VaultText(body, 9_000)))
        assertNull("the vault hasn't caught up: the server's is fetched", vaultCopyServing(event, VaultText(body, 4_999)))
        assertNull("the vault lacks the note: the server's is fetched", vaultCopyServing(event, null))
        // "On demand" on the phone: a placeholder holds only the properties, freshly written. The server can tell it
        // from a note that is only properties; the phone can't.
        assertNull(vaultCopyServing(event, VaultText("---\nStart: 2026-12-18\n---\n", 9_000)))
        // A text dropped because the vault held it: the vault's copy while it still is that text, else the server's.
        val widget = dedupedItems(JSONArray().put(item("n", "Lists/Groceries.md", "- [ ] milk", mtime = 9_000)), mapOf("Lists/Groceries.md" to "- [ ] milk")).getJSONObject(0)
        assertEquals("- [ ] milk", vaultCopyServing(widget, VaultText("- [ ] milk", 1)))
        assertNull(vaultCopyServing(widget, VaultText("- [x] milk", 1)))
        // No server time known: the vault's copy is taken.
        assertEquals(body, vaultCopyServing(JSONObject().put("path", "A.md"), VaultText(body, 1)))
        assertTrue(vaultCopyIsCurrent(1, null))
    }

    @Test
    fun aNoteHasABodyWhenAnythingFollowsItsProperties() {
        assertFalse(hasBody("---\nStart: 2026-12-18\n---\n"))
        assertFalse(hasBody("---\r\nStart: 2026-12-18\r\n---\r\n  \r\n"))
        assertFalse(hasBody(""))
        assertTrue(hasBody("---\nStart: 2026-12-18\n---\nBring the card"))
        assertTrue(hasBody("No properties, just text"))
        // An unclosed block isn't properties.
        assertTrue(hasBody("---\nnot closed"))
    }

    @Test
    fun theLinkedFolderReadsBackFromItsStoredForm() {
        val linked = LinkedVault("content://t", "primary:Documents/Family", "Family", "Documents/Family", 42)
        assertEquals(linked, LinkedVault.fromStored(JSONObject(linked.toStored().toString())))
        assertNull(LinkedVault.fromStored(JSONObject().put("tree", "content://t")))
        assertNull(LinkedVault.fromStored(null))
    }
}
