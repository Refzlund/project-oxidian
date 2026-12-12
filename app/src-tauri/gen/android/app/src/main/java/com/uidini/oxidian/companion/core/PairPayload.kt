package com.uidini.oxidian.companion.core

import java.net.URI
import java.net.URLDecoder

/** What a pairing QR code (or link) carries: where the vault is, and the one-time invite code. */
data class PairPayload(
    /** The server's base URL, without a trailing slash (`https://sync.example.workers.dev`). */
    val server: String,
    /** The vault's id, as in the server's `/api/vaults/<id>/` routes. */
    val vaultId: String,
    /** The widget invite's one-time code. */
    val code: String,
    /** The vault's name in Obsidian (for `obsidian://open?vault=`); null when the code didn't say. */
    val vaultName: String?,
)

/** Why a pairing payload was refused, in words the pairing screen can show as they are. */
class PairPayloadException(message: String) : IllegalArgumentException(message)

/** The vault id shape the server's router accepts (vault ids never start with `_`). */
private val VAULT_ID = Regex("^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$")

/**
 * @description Reads a pairing payload: `oxidian://pair?s=<server>&v=<vaultId>&c=<code>&n=<vault name>`, or
 * an `https://…` link carrying the same query parameters (a QR code scanned by the phone's camera app opens
 * such a link).
 * @param text - the scanned or typed text; surrounding spaces are ignored
 * @returns the payload's fields, checked
 * @throws PairPayloadException when it isn't a pairing link, or a field is missing or malformed
 * @example parsePairPayload("oxidian://pair?s=https%3A%2F%2Fsync.example.dev&v=home&c=AbC&n=My%20Vault")
 */
fun parsePairPayload(text: String): PairPayload {
    val trimmed = text.trim()
    val uri = try {
        URI(trimmed)
    } catch (e: Exception) {
        throw PairPayloadException("That isn’t a pairing link. It starts with oxidian://pair.")
    }
    val scheme = uri.scheme?.lowercase()
    val isApp = scheme == "oxidian" && (uri.host?.lowercase() == "pair" || uri.schemeSpecificPart.startsWith("pair") || uri.schemeSpecificPart.startsWith("//pair"))
    val isWeb = scheme == "https" || scheme == "http"
    if (!isApp && !isWeb) throw PairPayloadException("That isn’t a pairing link. It starts with oxidian://pair.")

    val query = queryOf(uri.rawQuery)
    val server = query["s"]?.trim()?.trimEnd('/')
        ?: throw PairPayloadException("The pairing link has no server address. Show the QR code in Obsidian again.")
    val serverUri = try {
        URI(server)
    } catch (e: Exception) {
        throw PairPayloadException("The pairing link’s server address isn’t a web address.")
    }
    val serverScheme = serverUri.scheme?.lowercase()
    if ((serverScheme != "https" && serverScheme != "http") || serverUri.host.isNullOrEmpty()) {
        throw PairPayloadException("The pairing link’s server address isn’t a web address.")
    }
    val vaultId = query["v"]?.trim().orEmpty()
    if (!VAULT_ID.matches(vaultId)) throw PairPayloadException("The pairing link has no vault, or a broken one.")
    val code = query["c"]?.trim().orEmpty()
    if (code.isEmpty()) throw PairPayloadException("The pairing link has no invite code.")
    val name = query["n"]?.trim()?.takeIf { it.isNotEmpty() }
    return PairPayload(server, vaultId, code, name)
}

/**
 * The decoded query parameters of a URI (the first of repeated names wins).
 * @throws PairPayloadException for a broken `%` escape
 */
internal fun queryOf(raw: String?): Map<String, String> {
    if (raw.isNullOrEmpty()) return emptyMap()
    val out = LinkedHashMap<String, String>()
    for (part in raw.split('&')) {
        if (part.isEmpty()) continue
        val eq = part.indexOf('=')
        val key = decode(if (eq < 0) part else part.substring(0, eq))
        val value = if (eq < 0) "" else decode(part.substring(eq + 1))
        out.putIfAbsent(key, value)
    }
    return out
}

private fun decode(text: String): String = try {
    URLDecoder.decode(text, "UTF-8")
} catch (e: IllegalArgumentException) {
    throw PairPayloadException("The pairing link is damaged. Show the QR code in Obsidian again.")
}
