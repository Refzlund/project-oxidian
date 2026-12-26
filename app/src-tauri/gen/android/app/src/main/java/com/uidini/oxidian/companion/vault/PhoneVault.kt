package com.uidini.oxidian.companion.vault

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import com.uidini.oxidian.calendar.Field
import com.uidini.oxidian.calendar.PROP
import com.uidini.oxidian.calendar.propertyNames
import com.uidini.oxidian.calendar.propsFromJsonObject
import com.uidini.oxidian.calendar.readCalendarSettings
import com.uidini.oxidian.companion.core.CALENDAR_SUB
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.INK_SUB
import com.uidini.oxidian.companion.core.LinkState
import com.uidini.oxidian.companion.core.LinkedVault
import com.uidini.oxidian.companion.core.NOTE_SUB_PREFIX
import com.uidini.oxidian.companion.core.Store
import com.uidini.oxidian.companion.core.TEXT_HASH_KEY
import com.uidini.oxidian.companion.core.VIEW_SUB_PREFIX
import com.uidini.oxidian.companion.core.copy
import com.uidini.oxidian.companion.core.dedupedItems
import com.uidini.oxidian.companion.core.dropTexts
import com.uidini.oxidian.companion.core.markDeduped
import com.uidini.oxidian.companion.core.markTried
import com.uidini.oxidian.companion.core.markerVerdict
import com.uidini.oxidian.companion.core.pathsWithText
import com.uidini.oxidian.companion.core.storedText
import com.uidini.oxidian.companion.core.str
import com.uidini.oxidian.companion.vault.install.InstallFlow
import com.uidini.oxidian.companion.vault.install.InstallPhase
import com.uidini.oxidian.companion.work.Background
import org.json.JSONArray
import org.json.JSONObject

/*
	──────────────────────────────
	   The linked vault, at run time
	──────────────────────────────
	Whether the vault folder linked in Settings can be read now, the texts read from it, and the permission to
	read it. What is decided is VaultLink.kt's (pure, tested); `Core` fetches with it, the widgets and the
	snapshot read through it.

	→ KEY: the folder's state is looked at again at most every `LOOK_MS` (and afresh at the start of every fetch,
	  which decides whether the calendar is asked without texts). Reading the marker is one listing and one small
	  file.
	→ KEY: a folder that stops being readable while linked asks for a refresh: the subscriptions then bring
	  texts again, as without a vault (`Core.fetchAll`).
	→ Only Ink notes' and Note widgets' texts are kept at all, and only where the vault's copy differs (`deduped`,
	  `dedupeStored`, `vaultHashes` for `Core.fillServerTexts`); the calendar's and views' notes come without
	  texts while linked, and the event page asks for one when shown.
	→ KEY: a note read from the vault whose file no longer has its fingerprint (`InVault.Changed`) asks for a
	  refresh (`refetch`): with the server's fingerprints the refresh fetches the server's text for it; with a
	  dropped text (an older server) the subscription is fetched whole again. Only once per fingerprint
	  (VaultLink.kt `TEXT_TRIED_KEY`): a text the server can't send (too long, refused) would otherwise make every
	  fetch ask for the next, back to back while the app is open and on each widget redraw while it is closed.
*/
object PhoneVault {
    private const val TAG = "OxidianCompanion"

    /** How long a look at the folder's state is reused. */
    private const val LOOK_MS = 30_000L

    /** One look at the linked folder: its state, and the reader that keeps its listings and texts. */
    private class Look(val state: LinkState, val folder: LinkedVault, val reader: VaultReader, val at: Long)

    @Volatile
    private var look: Look? = null

    /**
     * @description The linked folder's state, or null when none is linked. Looked at again when the last look is
     * older than `LOOK_MS`, or `fresh`.
     * @param fresh - look again now (the start of a fetch)
     */
    fun state(context: Context, fresh: Boolean = false): LinkState? = current(context, fresh)?.state

    /** @description The reader of the linked folder while it can be read (`LinkState.LINKED`); null otherwise. */
    fun reader(context: Context): VaultReader? = current(context, false)?.takeIf { it.state == LinkState.LINKED }?.reader

    /** @description Forgets the last look (the link changed), so the next one reads the folder again. */
    fun forget() {
        look = null
    }

    /** @description The last look, or a new one (see `state`). */
    private fun current(context: Context, fresh: Boolean): Look? {
        val folder = Core.vaultSetup().linked ?: return null.also { look = null }
        val last = look?.takeIf { it.folder == folder }
        val now = System.currentTimeMillis()
        if (last != null && !fresh && now - last.at < LOOK_MS) return last
        val reader = last?.reader ?: VaultReader(context.contentResolver, Uri.parse(folder.tree), folder.root)
        if (fresh) reader.forgetListings()
        val next = Look(stateOf(context, folder, reader), folder, reader, now)
        look = next
        if (last?.state == LinkState.LINKED && next.state != LinkState.LINKED) {
            // RECOVER: the subscriptions bring texts again with the next fetch; asked for now rather than at the
            // next push or the quarter-hourly refresh.
            Log.w(TAG, "[oxidian-companion] the vault on this phone can't be read now (${next.state.word}); texts come from the server again")
            Background.refreshSoon(context, expedited = false)
        }
        return next
    }

    /** @description Looks at the folder: the permission, the folder, then the plugin's marker against the pairing. */
    private fun stateOf(context: Context, folder: LinkedVault, reader: VaultReader): LinkState {
        val pairing = Core.pairing() ?: return LinkState.WAITING
        val granted = context.contentResolver.persistedUriPermissions.any { it.uri.toString() == folder.tree && it.isReadPermission }
        if (!granted) return LinkState.LOST
        return try {
            if (!reader.exists()) LinkState.LOST else markerVerdict(reader.marker(), pairing)
        } catch (e: VaultUnreadable) {
            // RECOVER: read as lost; texts come from the server.
            Log.w(TAG, "[oxidian-companion] the vault folder on this phone can't be read", e)
            LinkState.LOST
        }
    }

    /**
     * @description A note's text and time from the linked folder; null when it isn't readable now or lacks the note.
     * A refused read makes the next use look at the folder again.
     * @param path - the note's vault path, as the server sent it
     */
    fun text(context: Context, path: String): VaultText? {
        val reader = reader(context) ?: return null
        return try {
            reader.read(path)
        } catch (e: VaultUnreadable) {
            // RECOVER: no text from the vault; `current` looks again (and asks for a refresh) on the next use.
            Log.w(TAG, "[oxidian-companion] reading a note from the vault on this phone was refused", e)
            look = look?.let { Look(it.state, it.folder, it.reader, 0L) }
            null
        }
    }

    /**
     * @description Keeps the permission to read a picked tree across restarts, and to write it when the picker granted
     * that too.
     * → WHY write: the app keeps two device-local files in the vault's `.oxidian/` folder, `mobile-data.json` (the
     *   mobile-data limits, which the plugin also edits) and `network.json` (whether the phone is on mobile data or
     *   roaming, which only the app can tell the plugin). See mobiledata/VaultFiles.kt. Nothing else is written.
     * → A picker that granted only reading still links: the folder is read as before, and those two files simply
     *   aren't written there.
     * @returns false when Android won't keep even the reading (a picker answer that isn't persistable)
     */
    fun keep(context: Context, tree: Uri): Boolean {
        try {
            context.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            return true
        } catch (e: SecurityException) {
            // RECOVER: no write grant to keep; reading alone is tried next, and the mobile-data files skip this folder.
            Log.w(TAG, "[oxidian-companion] Android wouldn't keep the permission to write the vault folder; keeping reading only", e)
        }
        return try {
            context.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            true
        } catch (e: SecurityException) {
            // REPORT: the folder can't be linked; the caller says so (or, after an install, simply doesn't link).
            Log.e(TAG, "[oxidian-companion] Android wouldn't keep the permission to read the vault folder", e)
            false
        }
    }

    /**
     * @description Gives back the permission to read a tree (unlinked, or replaced by another), and to write it unless
     * the install still holds that folder (its writing is the install's, InstallFlow.kt). An install that isn't finished
     * keeps both: it can't go on without them.
     */
    fun release(context: Context, tree: String) {
        val install = InstallFlow.load()
        if (install.tree == tree && install.phase != InstallPhase.DONE && install.phase != InstallPhase.IDLE) return
        if (install.tree != tree) {
            try {
                context.contentResolver.releasePersistableUriPermission(Uri.parse(tree), Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            } catch (e: SecurityException) {
                // RECOVER: no write grant was held (a link from before writing was kept, or a read-only picker), which is all this wanted.
                Log.w(TAG, "[oxidian-companion] there was no permission to write the old vault folder to give back", e)
            }
        }
        try {
            context.contentResolver.releasePersistableUriPermission(Uri.parse(tree), Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (e: SecurityException) {
            // RECOVER: it was gone already (the person took it in Android's settings), which is all this wanted.
            Log.w(TAG, "[oxidian-companion] the permission to read the old vault folder was already gone", e)
        }
    }

    // ── Texts ──

    /** Subscriptions already asked to be refreshed since the last fetch (`refetch`). */
    private val refetching = java.util.Collections.synchronizedSet(HashSet<String>())

    /**
     * @description A stored item's text: its own, or the vault's while the vault holds the server's version of it;
     * null otherwise, when a refresh is asked for if none was tried for its fingerprint (VaultLink.kt `storedText`).
     * @param subId - the subscription the item is stored in
     */
    private fun shownText(context: Context, subId: String, item: JSONObject): String? {
        val read = storedText(item, System.currentTimeMillis()) { item.str("path")?.let { text(context, it) } }
        if (read.fetch) refetch(context, subId, item)
        return read.text
    }

    /**
     * @description Asks for a refresh that brings the server's text of a note the vault doesn't hold as it should: with
     * the server's fingerprints the fetch gets it, and marks it tried if it can't (`Core.fillServerTexts`); a dropped
     * text (an older server) needs its subscription fetched whole (`full` 0, `SubscriptionChanges.base`), and is marked
     * tried here (`markTried`; the whole answer replaces the item). Once per subscription until the next fetch
     * (`fetched`), so a widget redrawn meanwhile doesn't ask again.
     */
    private fun refetch(context: Context, subId: String, item: JSONObject) {
        if (!refetching.add(subId)) return
        // RECOVER: shown without that text until the fetch; it says why in the log.
        Log.w(TAG, "[oxidian-companion] a note in $subId isn't in the vault on this phone as the server has it; fetching it")
        val path = item.str("path")
        if (!item.has(TEXT_HASH_KEY) && path != null) {
            Core.store.updateIf(Store.SUB_PREFIX + subId) { record ->
                val (items, _) = markTried(record.optJSONArray("items") ?: JSONArray(), listOf(path))
                record.put("items", items).put("full", 0L)
                true
            }
        }
        Background.refreshSoon(context, expedited = false)
    }

    /**
     * @description The fingerprint of the vault's copy of each item with the server's fingerprint and no text of its
     * own (`textsToFetch` compares them); a path the vault lacks is left out. Empty when the vault can't be read.
     */
    fun vaultHashes(context: Context, items: JSONArray): Map<String, String> {
        if (reader(context) == null) return emptyMap()
        return (0 until items.length()).mapNotNull { items.optJSONObject(it) }
            .filter { it.str("text") == null && it.has(TEXT_HASH_KEY) }
            .mapNotNull { it.str("path") }.distinct()
            .mapNotNull { path -> text(context, path)?.let { path to it.hash } }.toMap()
    }

    /** @description A fetch finished: a text that goes missing again may ask for another (`refetch`). */
    fun fetched() = refetching.clear()

    /**
     * @description The Ink notes' texts by file id, from their subscription (stored, or the vault's copy). Empty
     * without one (no vault linked: the calendar's own items carry the texts).
     */
    fun inkTexts(context: Context): Map<String, String> =
        Core.items(INK_SUB).mapNotNull { item -> item.str("fileId")?.let { id -> shownText(context, INK_SUB, item)?.let { id to it } } }.toMap()

    /**
     * @description An item with its text from the vault when its text is kept there (`InVault.Same`); the item itself
     * otherwise.
     * @param subId - the subscription the item is stored in
     */
    fun withText(context: Context, subId: String, item: JSONObject): JSONObject {
        if (item.str("text") != null) return item
        val text = shownText(context, subId, item) ?: return item
        return item.copy().put("text", text)
    }

    /**
     * @description The vault's text of each of `paths` it holds (for `itemsToStore`); empty when it can't be read.
     */
    fun vaultTexts(context: Context, paths: List<String>): Map<String, String> {
        if (reader(context) == null) return emptyMap()
        return paths.mapNotNull { path -> text(context, path)?.let { path to it.text } }.toMap()
    }

    /**
     * @description Drops each stored Ink and Note widget text the vault now holds exactly (it caught up after the
     * text came). The vault is read before the store is locked; the drop is checked again on the record as it is then.
     */
    fun dedupeStored(context: Context) {
        if (reader(context) == null) return
        for (name in Core.store.names(Store.SUB_PREFIX)) {
            val id = name.removePrefix(Store.SUB_PREFIX)
            if (id != INK_SUB && !id.startsWith(NOTE_SUB_PREFIX)) continue
            val items = Core.store.readJson(name)?.optJSONArray("items") ?: continue
            val copies = pathsWithText(items).mapNotNull { path -> text(context, path)?.let { path to it.text } }.toMap()
            if (copies.isEmpty()) continue
            Core.store.updateIf(name) { record ->
                val before = record.optJSONArray("items") ?: return@updateIf false
                val after = dedupedItems(before, copies)
                if (after.toString() == before.toString()) return@updateIf false
                record.put("items", after)
                markDeduped(record)
                true
            }
        }
    }

    /**
     * @description Drops the texts the calendar's and views' stored answers carry, but for Ink notes' (drawn until the
     * Ink subscription has them): the vault holds them. For linking while offline; a fetch asks again without texts,
     * or (unlinked meanwhile) whole, with them (`dropTexts`).
     */
    fun dropEventTexts() {
        val settings = readCalendarSettings(Core.calendarsItem()?.optJSONObject("props")?.let(::propsFromJsonObject))
        val inkNames = (propertyNames(settings.propertyNames)[Field.INK].orEmpty() + PROP.INK).map { it.lowercase() }.toSet()
        val isInk = { item: JSONObject ->
            val props = item.optJSONObject("props")
            props != null && props.keys().asSequence().any { key -> key.lowercase() in inkNames && props.opt(key).let { it == true || it == "true" } }
        }
        for (name in Core.store.names(Store.SUB_PREFIX)) {
            val id = name.removePrefix(Store.SUB_PREFIX)
            if (id == CALENDAR_SUB || id.startsWith(VIEW_SUB_PREFIX)) Core.store.updateIf(name) { dropTexts(it, isInk) }
        }
    }
}
