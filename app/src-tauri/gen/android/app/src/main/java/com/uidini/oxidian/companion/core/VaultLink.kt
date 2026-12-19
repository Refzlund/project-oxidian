package com.uidini.oxidian.companion.core

import com.uidini.oxidian.companion.vault.VaultText
import com.uidini.oxidian.companion.vault.textHash
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/*
	──────────────────────────────
	   The vault on this phone, linked
	──────────────────────────────
	When the paired vault is also in Obsidian on this phone, the app reads note texts from its folder instead of
	keeping copies (Docs/Phone sees the whole vault (plan).md, part 4, option A). The server still decides which
	notes the calendar needs and sends their properties; only texts move to the vault. Pure (no Android), so the
	JVM tests (`VaultLinkTest`) check the decisions; `Core` and `VaultReader` do the reading.

	→ KEY: the folder is trusted only while Oxidian in it says it syncs THIS vault as THIS person: the plugin keeps
	  `PAIRED_FILE` there (`{server, vault, person}`; `.oxidian/` never syncs, so it is that device's own). Any
	  other state (no marker yet, another vault, the folder or the permission gone) is "not linked": the app works
	  as without a vault, from its next fetch (texts are asked for again then; one it can't make waits for the
	  connection).
	→ KEY: the server says a note changed only when something it SENDS changed (`signature` in
	  server/src/core/subscriptions.ts). Server 0.1.36+ sends, on a subscription without texts that asks for it,
	  each note's text fingerprint (`TEXT_HASH_KEY`: SHA-256 hex, `textHash` in VaultPaths.kt), and an edit to the
	  text alone then changes the item. The vault's copy is the server's exactly when its fingerprint matches.
	→ KEY: with such a server (`hashesAnswered`, learned from an answer and kept in the state), everything is
	  asked WITHOUT texts while linked: the calendar, its views, the Ink notes (their own small subscription,
	  `inkSpec`, so a drawing changed elsewhere still reaches the widgets) and Note widgets' notes. A note whose
	  vault copy doesn't match its fingerprint (Obsidian here hasn't synced yet, keeps it "On demand", or deleted
	  it) gets the server's text, for the Ink and Note widget notes kept on the item (`textsToFetch`,
	  `withServerTexts`) until the vault's copy matches (`dedupedItems` drops it then); for an event, fetched when
	  its page shows it and not kept (`vaultCopyServing`).
	→ KEY: an older server sends no fingerprint. Then the calendar and its views are still asked without texts,
	  but the Ink and Note widget notes WITH them (without them, a change to their text alone would never reach
	  the widgets while Obsidian on the phone is closed: it syncs only while open). Their texts are kept only where
	  the vault's copy differs (`dedupedItems`), with the dropped text's fingerprint (`IN_VAULT_KEY`), read from
	  the vault while its file still has it (`inVault`): the phone's Oxidian changes files no server change tells
	  of (a placeholder, a deletion, an edit in Obsidian here), and any of those reads as `Changed`, which fetches
	  the subscription whole again. An event's text then stands by its body and time (`hasBody`,
	  `vaultCopyIsCurrent`), and an edit to it made elsewhere shows once Obsidian on this phone has synced it.
	→ GOTCHA: a fetch of a note's text is never asked for back to back. An answer without the text marks that
	  fingerprint for good (`TEXT_TRIED_KEY`): the server sends no text past 64 K characters (256 K for an Ink
	  note) yet fingerprints up to a million, and the phone reads no vault file past 512 KB, so "fetch until it
	  matches" would never end. A fetch that failed (a refusal, 429, 5xx) is tried again after a wait that
	  grows from 15 minutes to a day (`TEXT_FAILED_KEY`, `textRetryDelay`), so one bad answer doesn't leave a
	  widget blank until the note changes.
*/

/**
 * The plugin's marker in a vault it syncs, relative to the vault folder (`PAIRED_FILE` in packages/protocol):
 * `{"server": "…", "vault": "…", "person": "…"}`. Never synced (`.oxidian/`).
 */
const val PAIRED_FILE = ".oxidian/paired.json"

/** The record key saying some of its items' texts are in the vault rather than stored. */
const val DEDUPED_KEY = "deduped"

/**
 * The item key saying its text was the vault's copy exactly, so it isn't stored: read it from the vault while the
 * vault's file still has this fingerprint (`textHash`), its value. Only for a server without fingerprints: with one,
 * the item's own `TEXT_HASH_KEY` says the same.
 */
const val IN_VAULT_KEY = "inVault"

/** The state key saying whether the server sends text fingerprints (`hashesAnswered`); absent: not known yet. */
const val TEXT_HASHES_KEY = "textHashes"

/**
 * The item key holding the fingerprint (`TEXT_HASH_KEY`, or `IN_VAULT_KEY` from an older server) for which a fetch
 * of the note's text was answered without it: the server sends no text that long (64 K characters, 256 K for an Ink
 * note, while it fingerprints up to a million), or the vault's file is too big to read here. (From an older server:
 * a whole fetch of its subscription was asked for, whose answer replaces the item, mark and all.) Not tried again for
 * that fingerprint: otherwise each fetch would ask for the next, endlessly (`storedText`). The server's next version
 * of the note comes without it, so a change is tried once more. A fetch that FAILED is `TEXT_FAILED_KEY`.
 */
const val TEXT_TRIED_KEY = "textTried"

/**
 * The item key recording a fetch of the note's text that FAILED (refused, rate-limited, a server error):
 * `{hash, at, tries}`, the fingerprint it was for, when (ms), and how many in a row. Not asked again for that
 * fingerprint until `textRetryDelay(tries)` after `at`; a text that comes clears it.
 */
const val TEXT_FAILED_KEY = "textFailed"

/** The first wait before a failed text fetch is tried again (`textRetryDelay`). */
private const val RETRY_FIRST_MS = 15 * 60_000L

/** The longest wait before a failed text fetch is tried again. */
private const val RETRY_MOST_MS = 24 * 3_600_000L

/**
 * @description How long to wait after the `tries`th failed fetch of a text in a row before asking again: 15 minutes,
 * doubling each time, at most a day.
 * @example textRetryDelay(1) == 15 * 60_000L; textRetryDelay(3) == 60 * 60_000L
 */
fun textRetryDelay(tries: Int): Long = (RETRY_FIRST_MS shl (tries.coerceIn(1, 8) - 1)).coerceAtMost(RETRY_MOST_MS)

/** Whether the linked folder can be read for texts now (contract `VaultLink.state`). */
enum class LinkState(
    /** The word the contract uses. */
    val word: String,
) {
    /** Oxidian in the folder syncs this vault as this person: texts are read from it. */
    LINKED("linked"),

    /** No marker yet (Oxidian there hasn't joined, or is a release before the marker): texts come from the server. */
    WAITING("waiting"),

    /** The folder's Oxidian syncs another vault, or this one as someone else: texts come from the server. */
    OTHER("other"),

    /** The folder or the app's permission to read it is gone: texts come from the server. */
    LOST("lost"),
}

/** The vault folder the app reads texts from. */
data class LinkedVault(
    /** The tree the person granted (`ACTION_OPEN_DOCUMENT_TREE`'s answer), as a string. */
    val tree: String,
    /** The vault folder's document id within that tree (the tree itself, or a folder the app made in it). */
    val root: String,
    /** The vault folder's name. */
    val folder: String,
    /** Where it is, for people (`Documents/Family`). */
    val location: String,
    /** When it was linked, ms since epoch. */
    val at: Long,
) {
    /** @description For the local file. */
    fun toStored(): JSONObject = JSONObject().put("tree", tree).put("root", root).put("folder", folder).put("location", location).put("at", at)

    companion object {
        /** @description Reads the local file's part; null when incomplete. */
        fun fromStored(json: JSONObject?): LinkedVault? {
            json ?: return null
            return LinkedVault(
                tree = json.str("tree") ?: return null,
                root = json.str("root") ?: return null,
                folder = json.str("folder") ?: return null,
                location = json.str("location") ?: json.str("folder") ?: return null,
                at = json.long("at") ?: 0L,
            )
        }
    }
}

/**
 * @description Whether a folder's marker vouches for it: `LINKED` when it names the paired server and vault (and
 * person, when both say one); `OTHER` when it names another; `WAITING` when there is none, or it can't be read (it
 * can't vouch either way).
 * @param text - the marker's text (`PAIRED_FILE`), or null when the folder has none
 * @param pairing - the app's pairing
 * @example markerVerdict("""{"server":"https://s.example","vault":"v1","person":"p1"}""", pairingTo("https://s.example/", "v1", "p1")) == LinkState.LINKED
 */
fun markerVerdict(text: String?, pairing: Pairing): LinkState {
    text ?: return LinkState.WAITING
    val json = try {
        JSONObject(text)
    } catch (e: JSONException) {
        // RECOVER: a damaged marker vouches for nothing; the plugin writes it again on its next start.
        return LinkState.WAITING
    }
    val server = json.str("server")?.let(::serverOrigin) ?: return LinkState.WAITING
    val vault = json.str("vault")?.takeIf { it.isNotEmpty() } ?: return LinkState.WAITING
    if (server != serverOrigin(pairing.server) || vault != pairing.vaultId) return LinkState.OTHER
    val person = json.str("person")?.takeIf { it.isNotEmpty() }
    // Another person of the same vault sees other notes, some maybe at the same paths.
    if (person != null && pairing.personId.isNotEmpty() && person != pairing.personId) return LinkState.OTHER
    return LinkState.LINKED
}

/**
 * @description Items with each text the vault holds exactly dropped; a text the vault lacks or holds differently (it
 * hasn't caught up) is kept. An item with the server's fingerprint (`TEXT_HASH_KEY`) is dropped only when its text is
 * the server's version (an edit shown before the server confirms it isn't); one without is marked with the dropped
 * text's fingerprint (`IN_VAULT_KEY`). An item without a text is kept as it is.
 * @param items - a subscription's items (not changed)
 * @param vault - the vault's text of each path read (a path missing: the vault doesn't have it)
 * @returns new items
 */
fun dedupedItems(items: JSONArray, vault: Map<String, String>): JSONArray {
    val out = JSONArray()
    for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val text = item.str("text")
        val path = item.str("path")
        val server = item.str(TEXT_HASH_KEY)
        when {
            text == null || path == null || vault[path] != text -> out.put(item)
            server != null -> out.put(if (textHash(text) == server) item.copy().apply { remove("text") } else item)
            else -> out.put(item.copy().apply { remove("text") }.put(IN_VAULT_KEY, textHash(text)))
        }
    }
    return out
}

/**
 * @description What an answer says of the server's text fingerprints, for a subscription that asked for them: true
 * when a note's item has one, false when its notes have none (a server before 0.1.36, which dropped the ask), null
 * when it holds no note to tell by (an answer of changes may hold nothing).
 * → NOTE: a note longer than a million characters comes without one even from a newer server; read as an older
 *   server, the phone only asks with texts again, as before.
 */
fun hashesAnswered(items: JSONArray): Boolean? {
    val notes = (0 until items.length()).mapNotNull { items.optJSONObject(it) }.filter { it.str("path")?.lowercase()?.endsWith(".md") == true }
    if (notes.isEmpty()) return null
    return notes.any { it.str(TEXT_HASH_KEY) != null }
}

/**
 * @description The paths of the items (server fingerprints) whose text the vault doesn't hold as the server does, that
 * hold none of their own, and that may be fetched now (`mayFetchText`): the server's texts to fetch and keep
 * (`withServerTexts`).
 * @param items - an Ink or Note widget subscription's items
 * @param vault - the fingerprint of the vault's copy of each path read (missing: the vault lacks it)
 * @param now - the time now, in ms
 */
fun textsToFetch(items: JSONArray, vault: Map<String, String>, now: Long): List<String> =
    (0 until items.length()).mapNotNull { items.optJSONObject(it) }
        .filter { it.str("text") == null && it.str(TEXT_HASH_KEY) != null && vault[it.str("path")] != it.str(TEXT_HASH_KEY) && mayFetchText(it, now) }
        .mapNotNull { it.str("path") }.distinct()

/**
 * @description Items with each one at `paths` that reads its text from the vault marked as tried for its fingerprint
 * (`TEXT_TRIED_KEY`): a fetch of its text was made and didn't bring it, so none is asked again until the fingerprint
 * changes.
 * @param paths - the paths a fetch was tried for and brought no text
 * @returns new items, and whether any changed
 */
fun markTried(items: JSONArray, paths: Collection<String>): Pair<JSONArray, Boolean> {
    val out = JSONArray()
    var changed = false
    for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val fingerprint = vaultFingerprint(item)
        if (fingerprint != null && item.str("path") in paths && item.str(TEXT_TRIED_KEY) != fingerprint) {
            out.put(item.copy().put(TEXT_TRIED_KEY, fingerprint))
            changed = true
        } else {
            out.put(item)
        }
    }
    return out to changed
}

/** @description The fingerprint an item without a text of its own is read from the vault by; null for none. */
private fun vaultFingerprint(item: JSONObject): String? = if (item.has("text")) null else item.str(TEXT_HASH_KEY) ?: item.str(IN_VAULT_KEY)

/**
 * @description Items with each one at `paths` that reads its text from the vault marked as failed for its fingerprint
 * now (`TEXT_FAILED_KEY`): a fetch of its text went wrong, so it is asked again only after `textRetryDelay`, longer
 * each time in a row for the same fingerprint.
 * @param paths - the paths a failed fetch was for
 * @param now - the time now, in ms
 * @returns new items, and whether any changed
 */
fun markFailed(items: JSONArray, paths: Collection<String>, now: Long): Pair<JSONArray, Boolean> {
    val out = JSONArray()
    var changed = false
    for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val fingerprint = vaultFingerprint(item)
        if (fingerprint == null || item.str("path") !in paths) {
            out.put(item)
            continue
        }
        val before = item.optJSONObject(TEXT_FAILED_KEY)?.takeIf { it.str("hash") == fingerprint }
        val tries = (before?.optInt("tries") ?: 0) + 1
        out.put(item.copy().put(TEXT_FAILED_KEY, JSONObject().put("hash", fingerprint).put("at", now).put("tries", tries)))
        changed = true
    }
    return out to changed
}

/**
 * @description A subscription's items after a fetch of the server's texts for `wanted`: each text that came kept
 * (`withServerTexts`); a note the ANSWER left without its text marked tried for good (`markTried`); and when the fetch
 * itself failed (`texts` null), every wanted note marked failed, to be tried again later (`markFailed`).
 * @param wanted - the paths of these items the fetch asked for
 * @param texts - the server's text of each path it sent; null when the fetch failed
 * @param now - the time now, in ms
 * @returns new items, and whether any changed
 */
fun afterTextFetch(items: JSONArray, wanted: Collection<String>, texts: Map<String, String>?, now: Long): Pair<JSONArray, Boolean> {
    if (texts == null) return markFailed(items, wanted, now)
    val (filled, got) = withServerTexts(items, texts)
    val (marked, tried) = markTried(filled, wanted.filter { it !in texts })
    return marked to (got || tried)
}

/**
 * @description Whether a fetch of an item's text may be asked for now: it reads its text from the vault, no answer has
 * come without the text for its fingerprint (`TEXT_TRIED_KEY`), and the wait after a failed one is over
 * (`TEXT_FAILED_KEY`). A mark for another fingerprint (the note changed since) doesn't count.
 * @param now - the time now, in ms
 */
fun mayFetchText(item: JSONObject, now: Long): Boolean {
    val fingerprint = vaultFingerprint(item) ?: return false
    if (item.str(TEXT_TRIED_KEY) == fingerprint) return false
    val failed = item.optJSONObject(TEXT_FAILED_KEY)?.takeIf { it.str("hash") == fingerprint } ?: return true
    return now >= (failed.long("at") ?: 0L) + textRetryDelay(failed.optInt("tries", 1))
}

/**
 * @description Items given the server's texts where they hold none and the vault doesn't hold the server's version
 * (`textsToFetch`): kept until the vault catches up (`dedupedItems`).
 * @param texts - the server's text of each path fetched
 * @returns new items, and whether any changed
 */
fun withServerTexts(items: JSONArray, texts: Map<String, String>): Pair<JSONArray, Boolean> {
    val out = JSONArray()
    var changed = false
    for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val text = item.str("path")?.let(texts::get)
        if (text != null && item.str("text") == null && item.has(TEXT_HASH_KEY)) {
            out.put(item.copy().put("text", text).apply { remove(TEXT_TRIED_KEY); remove(TEXT_FAILED_KEY) })
            changed = true
        } else {
            out.put(item)
        }
    }
    return out to changed
}

/** @description The paths of the items that carry a text: what `dedupedItems` needs read from the vault. */
fun pathsWithText(items: JSONArray): List<String> =
    (0 until items.length()).mapNotNull { i -> items.optJSONObject(i)?.takeIf { it.str("text") != null }?.str("path") }.distinct()

/**
 * @description Marks a record (changing it) as holding texts in the vault when any item has `IN_VAULT_KEY`: such a
 * record is fetched whole when the vault can't be read (`SubscriptionChanges.base`), so the texts come back.
 * @returns the record
 */
fun markDeduped(record: JSONObject): JSONObject {
    val items = record.optJSONArray("items") ?: JSONArray()
    val any = (0 until items.length()).any { items.optJSONObject(it)?.has(IN_VAULT_KEY) == true }
    if (any) record.put(DEDUPED_KEY, true) else record.remove(DEDUPED_KEY)
    return record
}

/** A stored item's text as a widget shows it, and whether to ask for a fetch that would bring it. */
data class StoredText(
    /** The text: the item's own, or the vault's copy while it is the server's version; null for none. */
    val text: String?,
    /** No text, and a fetch may be asked for now (`mayFetchText`): it may bring it. */
    val fetch: Boolean,
)

/**
 * @description A stored Ink or Note widget item's text: its own, else the vault's copy while it is the server's version
 * (`inVault`). When it isn't, there is no text, and a fetch is asked for only when one may be now (`mayFetchText`).
 * @param now - the time now, in ms
 * @param copy - reads the vault's file at the item's path (only for an item reading its text from there); null when
 *   the vault lacks it or can't be read
 */
fun storedText(item: JSONObject, now: Long, copy: () -> VaultText?): StoredText {
    item.str("text")?.let { return StoredText(it, fetch = false) }
    if (vaultFingerprint(item) == null) return StoredText(null, fetch = false)
    return when (val held = inVault(item, copy())) {
        is InVault.Same -> StoredText(held.text, fetch = false)
        InVault.Changed -> StoredText(null, fetch = mayFetchText(item, now))
        InVault.NotMarked -> StoredText(null, fetch = false)
    }
}

/**
 * @description Whether a subscription's texts are kept only where the vault on this phone doesn't hold them: the Ink
 * notes' and Note widgets' while it is linked. The calendar's and views' come without texts then.
 */
fun dedupesTexts(subId: String, linked: Boolean): Boolean = linked && (subId == INK_SUB || subId.startsWith(NOTE_SUB_PREFIX))

/**
 * @description A fetched answer's items as they are stored: for a subscription that dedupes (`dedupesTexts`), each text
 * the vault holds exactly left out (`dedupedItems`); otherwise as they came.
 * @param vaultTexts - the vault's text of each of these paths it holds (a path left out: it doesn't)
 */
fun itemsToStore(subId: String, linked: Boolean, items: JSONArray, vaultTexts: (List<String>) -> Map<String, String>): JSONArray {
    if (!dedupesTexts(subId, linked)) return items
    val copies = vaultTexts(pathsWithText(items))
    return if (copies.isEmpty()) items else dedupedItems(items, copies)
}

/** What the vault's file says about a stored item, for its text. */
sealed interface InVault {
    /** The item wasn't stored without its text: its text, if any, is its own. */
    data object NotMarked : InVault

    /** The vault still holds the text exactly as it was dropped. */
    data class Same(val text: String) : InVault

    /** The vault's file changed, went, or became a placeholder since: the text must be fetched again. */
    data object Changed : InVault
}

/**
 * @description Whether a stored item's text is the vault's: compared by fingerprint (the server's `TEXT_HASH_KEY`, or
 * `IN_VAULT_KEY` from a server without one), so a file changed without the server knowing (a placeholder, a deletion,
 * an edit in Obsidian here) is never taken for it. An item holding its own text isn't asked about.
 * @param item - the stored item
 * @param copy - the vault's file at the item's path; null when the vault lacks it or can't be read now
 */
fun inVault(item: JSONObject, copy: VaultText?): InVault {
    if (item.has("text")) return InVault.NotMarked
    val hash = item.str(TEXT_HASH_KEY) ?: item.str(IN_VAULT_KEY) ?: return InVault.NotMarked
    return if (copy != null && copy.hash == hash) InVault.Same(copy.text) else InVault.Changed
}

/**
 * @description Drops the texts of a record's items that `keep` doesn't pick (changing the record). A record that lost
 * any is due for a whole fetch (`full` 0, as `SubscriptionChanges.base` reads it), so a fetch made without a linked
 * vault brings them back rather than asking for changes only.
 * @returns whether anything was dropped
 */
fun dropTexts(record: JSONObject, keep: (JSONObject) -> Boolean): Boolean {
    val items = record.optJSONArray("items") ?: return false
    var changed = false
    for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        if (item.has("text") && !keep(item)) {
            item.remove("text")
            changed = true
        }
    }
    if (changed) record.put("full", 0L)
    return changed
}

/**
 * @description Whether the vault's copy of a note can stand for the server's by time: it changed no earlier than the
 * server's version did. The phone's Obsidian writes a synced note when it arrives, after it changed elsewhere, so an
 * older file hasn't caught up yet.
 * → GOTCHA: the server's `mtime` moves only when what it sends changes (see the file note), so for a note asked
 *   without its text this catches a vault behind on its properties, not on its text.
 * @param vaultModified - the vault file's last change, ms
 * @param serverMtime - the server item's `mtime`, ms; null when unknown (then the vault's copy is taken)
 */
fun vaultCopyIsCurrent(vaultModified: Long, serverMtime: Long?): Boolean = serverMtime == null || vaultModified >= serverMtime

/**
 * @description Whether a note has anything after its properties: a placeholder ("On demand", not downloaded here) has
 * only its frontmatter, as does a note that is only properties; only the server can tell them apart. Frontmatter as
 * Obsidian finds it (NoteLines.kt `noteLines`, packages/metadata): only when the first line is exactly `---` (one
 * BOM dropped), closed by the first later line that STARTS with `---`, whose rest is body; `...` never closes it,
 * and with no closing line the whole note is body.
 */
fun hasBody(text: String): Boolean {
    val lines = text.split('\n')
    if (lines.firstOrNull()?.removeSuffix("\r")?.removePrefix("\uFEFF") != "---") return text.isNotBlank()
    val end = (1 until lines.size).firstOrNull { lines[it].startsWith("---") } ?: return true
    return lines[end].removePrefix("---").isNotBlank() || lines.drop(end + 1).any { it.isNotBlank() }
}

/**
 * @description The vault's copy of a stored note to show for it without asking the server, or null when the server's
 * must be fetched: with the server's fingerprint, exactly when the copy has it (`inVault`); a text dropped as the
 * vault's while the vault still holds it; from a server without fingerprints, a copy with a body (`hasBody`) no
 * older than the server's version (`vaultCopyIsCurrent`).
 * @param item - the stored item without a text (`mtime`, maybe `TEXT_HASH_KEY` or `IN_VAULT_KEY`)
 * @param copy - the vault's file at its path; null when the vault lacks it
 */
fun vaultCopyServing(item: JSONObject, copy: VaultText?): String? = when (val held = inVault(item, copy)) {
    is InVault.Same -> held.text
    InVault.Changed -> null
    InVault.NotMarked -> copy?.takeIf { hasBody(it.text) && vaultCopyIsCurrent(it.modified, item.long("mtime")) }?.text
}
