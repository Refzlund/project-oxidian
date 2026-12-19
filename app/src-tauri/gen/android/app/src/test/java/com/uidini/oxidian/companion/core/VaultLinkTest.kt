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

    /** The time the guards are asked at, ms. */
    private val now = 1_797_000_000_000L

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
        // Obsidian's edges (NoteLines.kt): `...` doesn't close it, a line starting `---` does and its rest is body.
        assertTrue("never closed, so all body", hasBody("---\nStart: 2026-12-18\n...\n"))
        assertFalse(hasBody("---\nStart: 2026-12-18\n...\nmore: 1\n---\n"))
        assertTrue(hasBody("---\nStart: 2026-12-18\n---tail\n"))
        assertFalse(hasBody("---\nStart: 2026-12-18\n---  \r\n"))
        assertFalse(hasBody("\uFEFF---\nStart: 2026-12-18\n---\n"))
    }

    // ── Fetching a text once per fingerprint ──

    /** What a widget shows for an item, and when it asks for a fetch: the four cases, the vault read only when needed. */
    @Test
    fun aWidgetShowsTheVaultsCopyOnlyWhileItIsTheServersAndAsksOncePerFingerprintOtherwise() {
        var reads = 0
        fun vault(text: String?) = { reads++; text?.let { VaultText(it, 1) } }
        // Its own text: the vault isn't read.
        assertEquals(StoredText("own", fetch = false), storedText(item("a", "A.md", "own"), now, vault("other")))
        assertEquals(0, reads)
        // No fingerprint to read the vault by: nothing, and nothing to ask.
        assertEquals(StoredText(null, fetch = false), storedText(item("b", "B.md"), now, vault("b")))
        assertEquals(0, reads)

        val hashed = hashed("c", "C.md", "server's")
        assertEquals(StoredText("server's", fetch = false), storedText(hashed, now, vault("server's")))
        // The vault's copy isn't the server's version: no text (never the vault's other copy), and a fetch asked.
        assertEquals(StoredText(null, fetch = true), storedText(hashed, now, vault("older")))
        assertEquals(StoredText(null, fetch = true), storedText(hashed, now, vault(null)))
        // Tried for this fingerprint already: not asked again, endlessly.
        val tried = markTried(JSONArray().put(hashed), listOf("C.md")).first.getJSONObject(0)
        assertEquals(textHash("server's"), tried.getString(TEXT_TRIED_KEY))
        assertEquals(StoredText(null, fetch = false), storedText(tried, now, vault("older")))
        // The server's next version is another fingerprint: tried once more.
        val next = tried.copy().put(TEXT_HASH_KEY, textHash("newer"))
        assertEquals(StoredText(null, fetch = true), storedText(next, now, vault("older")))
        // A text dropped from an older server's answer is guarded the same way.
        val dropped = dedupedItems(JSONArray().put(item("d", "D.md", "kept")), mapOf("D.md" to "kept"))
        assertEquals(StoredText(null, fetch = true), storedText(dropped.getJSONObject(0), now, vault("changed")))
        assertEquals(StoredText(null, fetch = false), storedText(markTried(dropped, listOf("D.md")).first.getJSONObject(0), now, vault("changed")))
    }

    @Test
    fun aTextTheServerCantSendIsntAskedForAgainUntilTheNoteChanges() {
        val items = JSONArray().put(hashed("big", "Big.md", "huge")).put(hashed("small", "Small.md", "small"))
        val vault = emptyMap<String, String>()
        assertEquals(listOf("Big.md", "Small.md"), textsToFetch(items, vault, now))
        // The fetch brought Small's text and none for Big.
        val (filled, got) = withServerTexts(items, mapOf("Small.md" to "small"))
        assertTrue(got)
        val (marked, triedAny) = markTried(filled, listOf("Big.md"))
        assertTrue(triedAny)
        assertEquals(emptyList<String>(), textsToFetch(marked, vault, now))
        // Marking again changes nothing; an item holding a text, or another path, isn't marked.
        assertFalse(markTried(marked, listOf("Big.md", "Small.md", "Other.md")).second)
        assertFalse(marked.getJSONObject(1).has(TEXT_TRIED_KEY))
        // A text that does come later clears the mark, so a vault that falls behind again asks once more.
        val came = withServerTexts(marked, mapOf("Big.md" to "huge")).first.getJSONObject(0)
        assertEquals("huge", came.getString("text"))
        assertFalse(came.has(TEXT_TRIED_KEY))
        val dropped = dedupedItems(JSONArray().put(came), mapOf("Big.md" to "huge")).getJSONObject(0)
        assertEquals(StoredText(null, fetch = true), storedText(dropped, now) { VaultText("placeholder", 1) })
    }

    /**
     * A fetch that FAILED (429, 5xx, a refusal) isn't the server saying it has no text: it is tried again, never back to
     * back, after 15 minutes, then 30, and so on up to a day. Only an answer without the text marks it for good.
     */
    @Test
    fun aFailedTextFetchIsTriedAgainLaterNeverBackToBack() {
        val minute = 60_000L
        val items = JSONArray().put(hashed("n", "N.md", "server's")).put(hashed("o", "O.md", "other"))
        val vault = mapOf("N.md" to textHash("older"))
        val copy = { VaultText("older", 1) }
        assertEquals(listOf("N.md", "O.md"), textsToFetch(items, vault, now))

        val (failed, changed) = afterTextFetch(items, listOf("N.md"), null, now)
        assertTrue(changed)
        val item = { at: JSONArray -> at.getJSONObject(0) }
        // Not again at once, nor from a widget redrawn: no loop.
        for (later in listOf(0L, 14 * minute)) {
            assertEquals(listOf("O.md"), textsToFetch(failed, vault, now + later))
            assertEquals(StoredText(null, fetch = false), storedText(item(failed), now + later, copy))
        }
        // After 15 minutes, once more; a second failure waits 30.
        assertEquals(listOf("N.md", "O.md"), textsToFetch(failed, vault, now + 15 * minute))
        assertEquals(StoredText(null, fetch = true), storedText(item(failed), now + 15 * minute, copy))
        val again = afterTextFetch(failed, listOf("N.md"), null, now + 15 * minute).first
        assertEquals(2, item(again).getJSONObject(TEXT_FAILED_KEY).getInt("tries"))
        assertFalse(mayFetchText(item(again), now + 44 * minute))
        assertTrue(mayFetchText(item(again), now + 45 * minute))
        // The wait grows to a day and stays there.
        assertEquals(listOf(15L, 30, 60, 120, 240, 480, 960, 1440, 1440, 1440), (1..10).map { textRetryDelay(it) / minute })

        // An answer without the text: not asked again for this fingerprint, however long it waits.
        val answered = afterTextFetch(again, listOf("N.md"), emptyMap(), now + 2 * 60 * minute).first
        assertFalse(mayFetchText(item(answered), now + 30 * 24 * 60 * minute))
        // A text that comes clears both marks.
        val came = afterTextFetch(again, listOf("N.md"), mapOf("N.md" to "server's"), now + 45 * minute).first
        assertEquals("server's", item(came).getString("text"))
        assertFalse(item(came).has(TEXT_FAILED_KEY) || item(came).has(TEXT_TRIED_KEY))
        // The note changed since: its new fingerprint is fetched at once, the old failure counts for nothing.
        val changedNote = item(again).copy().put(TEXT_HASH_KEY, textHash("newer"))
        assertTrue(mayFetchText(changedNote, now + minute))
    }

    @Test
    fun onlyTheInkAndNoteWidgetTextsAreKeptOnlyWhereTheVaultDiffers() {
        val items = JSONArray().put(item("a", "A.md", "same")).put(item("b", "B.md", "server's"))
        val vault = mapOf("A.md" to "same", "B.md" to "older")
        var asked: List<String>? = null
        val read = { paths: List<String> -> asked = paths; vault.filterKeys { it in paths } }
        for (id in listOf(INK_SUB, NOTE_SUB_PREFIX + "x")) {
            val stored = itemsToStore(id, linked = true, items, read)
            assertFalse(stored.getJSONObject(0).has("text"))
            assertEquals("server's", stored.getJSONObject(1).getString("text"))
            assertEquals(listOf("A.md", "B.md"), asked)
        }
        // The calendar's and views' items, and anything while not linked, are stored as they came.
        asked = null
        for ((id, linked) in listOf(CALENDAR_SUB to true, VIEW_SUB_PREFIX + "x" to true, INK_SUB to false, NOTE_SUB_PREFIX + "x" to false)) {
            assertEquals(items.toString(), itemsToStore(id, linked, items, read).toString())
        }
        assertNull("the vault isn't read for them", asked)
        assertTrue(dedupesTexts(INK_SUB, true))
        assertFalse(dedupesTexts(INK_SUB, false))
    }

    // ── With the server's fingerprints (0.1.36+) ──

    private fun hashed(id: String, path: String, of: String, text: String? = null, mtime: Long = 100) =
        item(id, path, text, mtime).put(TEXT_HASH_KEY, textHash(of))

    @Test
    fun whetherTheServerSendsFingerprintsIsToldByItsNotes() {
        assertEquals(true, hashesAnswered(JSONArray().put(item("a", "A.md")).put(hashed("b", "B.md", "b"))))
        // A server before 0.1.36 drops the ask: its notes come without.
        assertEquals(false, hashesAnswered(JSONArray().put(item("a", "A.md")).put(item("b", "Notes/B.MD"))))
        // Nothing to tell by: no notes (an answer of changes may hold none), or only other files.
        assertNull(hashesAnswered(JSONArray()))
        assertNull(hashesAnswered(JSONArray().put(item("c", "Calendar/Calendar.base"))))
    }

    /** The fingerprint replaces the time and body guesses: the vault's copy is the server's exactly when it matches. */
    @Test
    fun aNoteWithTheServersFingerprintIsTheVaultsCopyExactlyWhenItMatches() {
        val body = "---\nStart: 2026-12-18\n---\nBring the card\n"
        val event = hashed("e", "Calendar/Dentist.md", body, mtime = 9_000)
        assertEquals(InVault.Same(body), inVault(event, VaultText(body, 1)))
        // Older on disk than the server's version: the old guess would have fetched the server's; the copy is the same.
        assertEquals(body, vaultCopyServing(event, VaultText(body, 1)))
        // Newer on disk, with a body, but not the server's version (an edit made elsewhere, not synced here yet).
        assertNull(vaultCopyServing(event, VaultText("$body\nmore", 20_000)))
        assertEquals(InVault.Changed, inVault(event, null))
        // A note that is only properties: the old guess took it for a placeholder; the fingerprint knows.
        val onlyProps = "---\nStart: 2026-12-18\n---\n"
        assertEquals(onlyProps, vaultCopyServing(hashed("p", "Calendar/P.md", onlyProps), VaultText(onlyProps, 1)))
        // An item holding its own text (the server's, kept until the vault catches up) isn't asked about.
        assertEquals(InVault.NotMarked, inVault(hashed("k", "K.md", "two", text = "two"), VaultText("one", 1)))
    }

    @Test
    fun theServersTextIsFetchedForEachNoteTheVaultDoesntHoldAsTheServerDoes() {
        val items = JSONArray()
            .put(hashed("same", "Lists/Groceries.md", "milk"))
            .put(hashed("behind", "Lists/Todo.md", "call"))
            .put(hashed("missing", "Lists/New.md", "new"))
            .put(hashed("again", "Lists/New.md", "new"))
            .put(hashed("kept", "Lists/Kept.md", "kept", text = "kept"))
            .put(item("old", "Lists/Old.md"))
        val vault = mapOf("Lists/Groceries.md" to textHash("milk"), "Lists/Todo.md" to textHash("call?"))
        assertEquals(listOf("Lists/Todo.md", "Lists/New.md"), textsToFetch(items, vault, now))

        val (filled, changed) = withServerTexts(items, mapOf("Lists/Todo.md" to "call", "Lists/New.md" to "new", "Lists/Groceries.md" to "milk"))
        assertTrue(changed)
        val byId = (0 until filled.length()).associate { filled.getJSONObject(it).getString("fileId") to filled.getJSONObject(it) }
        assertEquals("call", byId.getValue("behind").getString("text"))
        assertEquals("new", byId.getValue("again").getString("text"))
        // The fingerprint stays, so the text goes once the vault has the same.
        assertEquals(textHash("call"), byId.getValue("behind").getString(TEXT_HASH_KEY))
        // Only where it holds none and has a fingerprint (a fetched text for any other is ignored).
        assertFalse(byId.getValue("old").has("text"))
        assertFalse("the items given aren't changed", items.getJSONObject(1).has("text"))
        assertFalse(withServerTexts(filled, mapOf("Lists/Todo.md" to "call")).second)
    }

    @Test
    fun aServersTextIsKeptUntilTheVaultHoldsTheServersVersion() {
        val kept = JSONArray().put(hashed("a", "A.md", "two", text = "two"))
        assertEquals("two", dedupedItems(kept, mapOf("A.md" to "one")).getJSONObject(0).getString("text"))
        val caughtUp = dedupedItems(kept, mapOf("A.md" to "two")).getJSONObject(0)
        assertFalse(caughtUp.has("text"))
        // No mark of its own: the server's fingerprint says the same, and the record isn't fetched whole for it.
        assertFalse(caughtUp.has(IN_VAULT_KEY))
        assertFalse(markDeduped(JSONObject().put("items", JSONArray().put(caughtUp))).has(DEDUPED_KEY))
        // An edit shown before the server has it isn't the server's version, even once the vault holds the same.
        val edited = JSONArray().put(hashed("b", "B.md", "- [ ] milk", text = "- [x] milk"))
        assertEquals("- [x] milk", dedupedItems(edited, mapOf("B.md" to "- [x] milk")).getJSONObject(0).getString("text"))
    }

    @Test
    fun theLinkedFolderReadsBackFromItsStoredForm() {
        val linked = LinkedVault("content://t", "primary:Documents/Family", "Family", "Documents/Family", 42)
        assertEquals(linked, LinkedVault.fromStored(JSONObject(linked.toStored().toString())))
        assertNull(LinkedVault.fromStored(JSONObject().put("tree", "content://t")))
        assertNull(LinkedVault.fromStored(null))
    }
}
