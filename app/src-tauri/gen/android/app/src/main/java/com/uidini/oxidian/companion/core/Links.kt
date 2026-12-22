package com.uidini.oxidian.companion.core

import org.json.JSONObject

/*
	──────────────────────────────
	   Links: join links and phone pairings made on the phone
	──────────────────────────────
	Settings → Vault and sync → Links makes three kinds of link, as the plugin's People.svelte and PairPhone.svelte do:
	  • "Set up a computer": a `device` link for this phone's own person (the join page offers the installer);
	  • "Invite someone": a `person` link (admins only: the app can't know whether its person is one, so it asks, and
	    the server's `forbidden` reads "Only an admin can invite people");
	  • "Pair another phone": a `widget` code, as a QR code of the plugin's `oxidian://pair?…` link, and the join page
	    to share. No folders are sent: a phone's key isn't limited by them any more.
	Each is made only right after "Confirm it's you", whose step-up signature the invite carries (IdentityCheck.kt,
	StepUpKey.kt). The builders are pure (`LinksTest`); `makeLink` does the asking.

	→ KEY: a link is a bearer secret: it is shown, copied (marked sensitive) and shared only on the person's tap, and
	  never logged.
	→ KEY: a 400 (`bad-request`) from a server half-way through a deploy is "try again later", never a broken key.
*/

/** The invite kinds a phone may make. */
val LINK_KINDS = setOf("device", "person", "widget")

/**
 * @description JavaScript's `encodeURIComponent`: everything but `A-Z a-z 0-9 - _ . ! ~ * ' ( )` as UTF-8 `%XX`.
 */
fun encodeUriComponent(text: String): String = buildString {
    for (byte in text.toByteArray(Charsets.UTF_8)) {
        val c = byte.toInt() and 0xff
        val ch = c.toChar()
        if (ch in 'A'..'Z' || ch in 'a'..'z' || ch in '0'..'9' || ch in "-_.!~*'()") append(ch) else append("%%%02X".format(c))
    }
}

/**
 * @description `URLSearchParams`' encoding of one value (application/x-www-form-urlencoded): space as `+`, and
 * everything but `A-Z a-z 0-9 * - . _` as UTF-8 `%XX`.
 */
fun formEncode(text: String): String = buildString {
    for (byte in text.toByteArray(Charsets.UTF_8)) {
        val c = byte.toInt() and 0xff
        val ch = c.toChar()
        when {
            ch == ' ' -> append('+')
            ch in 'A'..'Z' || ch in 'a'..'z' || ch in '0'..'9' || ch in "*-._" -> append(ch)
            else -> append("%%%02X".format(c))
        }
    }
}

/**
 * @description The join page for a code (protocol join.ts `joinUrl`): `<server>/join/<vault>/<code>`.
 * @example joinPageUrl("https://sync.example.com", "home", "AbCd1234efGH") → "https://sync.example.com/join/home/AbCd1234efGH"
 */
fun joinPageUrl(server: String, vault: String, code: String): String = "$server/join/${encodeUriComponent(vault)}/${encodeUriComponent(code)}"

/**
 * @description The phone pairing link the plugin shows as a QR code (invite.ts `phonePairLink`):
 * `oxidian://pair?s=<server>&v=<vault>&c=<code>&n=<vault name>`, which the other phone's Pair screen scans.
 */
fun phonePairLink(server: String, vault: String, code: String, vaultName: String): String =
    "oxidian://pair?s=${formEncode(server.trimEnd('/'))}&v=${formEncode(vault)}&c=${formEncode(code)}&n=${formEncode(vaultName)}"

/**
 * @description A link made, for the screen: what to share (the join page) and what the QR code carries (the join
 * page, or for another phone the pairing link its Pair screen reads).
 */
fun madeLink(kind: String, server: String, vault: String, code: String, vaultName: String): JSONObject {
    val page = joinPageUrl(server, vault, code)
    val qr = if (kind == "widget") phonePairLink(server, vault, code, vaultName) else page
    return JSONObject().put("kind", kind).put("url", page).put("qr", qr)
}

/**
 * @description Asks the server for an invite code (`POST invites {kind, stepUp}`), as the phone: for its own person
 * (`device`, `widget`), or someone new (`person`). Blocking: the caller runs it on Dispatchers.IO.
 * @param stepUp - `{at, signature}` from the identity check just passed
 * @param vaultName - the vault's name for the ready vault's folder, or null
 * @throws CompanionException `forbidden`: for a person link "Only an admin can invite people"; else the signature was
 *   refused (most often the phone's clock)
 * @throws ApiError for anything else (`bad-request` included, which the caller reads as "try again later")
 */
fun createInvite(kind: String, stepUp: JSONObject, vaultName: String? = null): String {
    val body = JSONObject().put("kind", kind).put("stepUp", stepUp)
    vaultName?.let { body.put("vaultName", it) }
    val answer = try {
        Core.signedIn { api, token -> api.call("POST", "invites", body, token) }
    } catch (e: ApiError) {
        if (e.code != "forbidden") throw e
        val words = if (kind == "person") "Only an admin can invite people."
        else "The server didn’t accept the phone’s confirmation. Check the phone’s date and time are set automatically, then try again."
        throw CompanionException("forbidden", words, e)
    }
    return answer.str("code") ?: throw ApiError("server-error", 200)
}

/**
 * @description Makes one link after a passed identity check for its kind: registers the step-up key the first time,
 * asks for the code, and builds what the screen shows (`madeLink`).
 * @throws CompanionException `identity` (no check just passed), `not-paired`, `older-server`, `key-conflict`, `key-lost`,
 *   `forbidden`, `try-later` (a server mid-deploy), `offline`, or the server's refusal
 */
fun makeLink(kind: String): JSONObject {
    require(kind in LINK_KINDS) { "an invite kind the phone may make" }
    val stepUp = IdentityCheck.takePass(kind) ?: throw CompanionException("identity", "Confirm it’s you first.")
    val pairing = Core.pairing() ?: throw CompanionException("not-paired", "Pair the app with your vault first.")
    val server = serverOrigin(pairing.server) ?: throw CompanionException("not-paired", "The app’s server address can’t be read. Pair it again.")
    try {
        if (!StepUpKey.ensureRegistered()) {
            throw CompanionException("older-server", "This server can’t make links from the phone yet. Ask whoever runs it to update it, or make the link in Obsidian.")
        }
        val code = createInvite(kind, stepUp)
        return madeLink(kind, server, pairing.vaultId, code, pairing.vaultName ?: pairing.vaultId)
    } catch (e: ApiError) {
        throw CompanionException(
            if (e.status == 400) "try-later" else e.code,
            when {
                e.status == 400 -> "The server is being updated. Try again later."
                e.retryable -> "Couldn’t reach the server. Check the connection and try again."
                else -> "The server refused the link (${e.code}). Try again later."
            },
            e,
        )
    }
}
