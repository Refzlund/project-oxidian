package com.uidini.oxidian.companion.core

import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import java.net.URLEncoder

/*
	──────────────────────────────
	          Join links
	──────────────────────────────
	A join link (Docs/Easy setup (design).md) reaches the app in two shapes: `oxidian://join?s=…&v=…&c=…&n=…`
	(the join page's "Open in the app"), and the join page's own address `https://<server>/join/<vault>/<code>`
	(scanned off an admin's screen, or pasted). A port of `packages/protocol/src/join.ts` as of 49beb3d, so the
	server, the plugin and the app read them alike; `JoinLinkTest` holds `join.test.ts`'s cases for the functions
	ported here (not the setup program's file names), plus vectors the TypeScript wrote.

	→ NOTE: one known difference. A broken `%` escape in an `oxidian://join` link's query refuses the whole link
	  here, where join.ts's URLSearchParams keeps it as text. Only the vault name could carry one (the other
	  fields' checks refuse a `%`), and the join page never writes one.

	→ KEY: a join code is a bearer secret until it is used. Reading a link, and asking the server about it
	  (`/info`), never uses it up: only the POST to `claim` does.
	→ GOTCHA: JavaScript's `trim()` and `\s` take Unicode spaces (no-break space, ideographic space, …) that
	  Kotlin's `trim()` and Java's `\s` leave, so `JS_SPACE` spells out JavaScript's set.
*/

/** Where a join code is used, and the vault's suggested folder name when the link carried one. */
data class JoinLink(
    /** The server's origin, `https://…` (or `http://` for a local test server), without a trailing slash. */
    val server: String,
    /** The vault's id, as in the server's `/api/vaults/<id>/` routes. */
    val vault: String,
    /** The join code: a 'person' or 'device' invite, usable once. */
    val code: String,
    /** The vault's name from an `oxidian://join` link's `n`; null for a join page address, which has none. */
    val vaultName: String?,
)

/** The vault id shape the server's router accepts (vault ids never start with `_`). */
private val VAULT = Regex("^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$")

/** randomId's base64url alphabet; recovery codes are longer, but they never travel as join links. */
private val CODE = Regex("^[A-Za-z0-9_-]{8,64}$")

/** JavaScript's WhiteSpace and LineTerminator characters (what its `trim()` and `\s` take). */
private const val JS_SPACE = "\t\n\u000B\u000C\r \u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF"

/** @description `text.trim()` as JavaScript does it. */
internal fun jsTrim(text: String): String = text.trim { it in JS_SPACE }

/**
 * @description A server address reduced to its origin, as `cleanServer` in join.ts: http or https, no path
 * beyond `/`, no query or fragment; the scheme and host lower-cased and a default port dropped, as a browser's
 * `URL.origin` does.
 * @param server - an address such as `https://sync.example.com/`
 * @returns the origin (`https://sync.example.com`), or null when it isn't a bare server address
 */
fun serverOrigin(server: String): String? {
    val uri = try {
        URI(jsTrim(server).trimEnd('/'))
    } catch (e: URISyntaxException) {
        return null
    }
    val scheme = uri.scheme?.lowercase() ?: return null
    if (scheme != "https" && scheme != "http") return null
    // A host with characters java.net.URI won't take as a host (an underscore) reads as no host: refused.
    val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
    if (uri.rawPath.orEmpty().let { it.isNotEmpty() && it != "/" }) return null
    if (!uri.rawQuery.isNullOrEmpty() || !uri.rawFragment.isNullOrEmpty()) return null
    val defaultPort = if (scheme == "https") 443 else 80
    val port = uri.port.takeIf { it != -1 && it != defaultPort }
    return "$scheme://$host" + (if (port != null) ":$port" else "")
}

/**
 * @description A join target with its fields checked and the server reduced to its origin (join.ts `joinTarget`).
 * @param vaultName - carried through as it is
 * @returns the target, or null when any field is malformed
 */
fun joinTarget(server: String, vault: String, code: String, vaultName: String? = null): JoinLink? {
    val origin = serverOrigin(server) ?: return null
    return if (VAULT.matches(vault) && CODE.matches(code)) JoinLink(origin, vault, code, vaultName) else null
}

/**
 * @description Reads a join page address, with or without a trailing `/…` such as `/vault.zip` (join.ts
 * `parseJoinUrl`).
 * @param link - the scanned or typed text; surrounding spaces are ignored
 * @returns the target (no vault name), or null when it isn't one
 * @example parseJoinUrl("https://sync.example.com/join/home/AbCd1234") → JoinLink("https://sync.example.com", "home", "AbCd1234", null)
 */
fun parseJoinUrl(link: String): JoinLink? {
    val uri = try {
        URI(jsTrim(link)).normalize()
    } catch (e: URISyntaxException) {
        return null
    }
    val scheme = uri.scheme ?: return null
    val authority = uri.rawAuthority ?: return null
    val match = JOIN_PATH.matchEntire(uri.rawPath ?: return null) ?: return null
    val vault = decodeComponent(match.groupValues[1]) ?: return null
    val code = decodeComponent(match.groupValues[2]) ?: return null
    return joinTarget("$scheme://$authority", vault, code)
}

private val JOIN_PATH = Regex("^/join/([^/]+)/([^/]+)(/.*)?$")

/** @description JavaScript's `decodeURIComponent` (a `+` stays a `+`); null for a broken `%` escape. */
private fun decodeComponent(text: String): String? = try {
    URLDecoder.decode(text.replace("+", "%2B"), "UTF-8")
} catch (e: IllegalArgumentException) {
    null
}

/**
 * @description Reads the companion app's join link `oxidian://join?s=…&v=…&c=…&n=…` (join.ts `parseAppJoinLink`).
 * @param link - the link; surrounding spaces are ignored
 * @returns the target with the vault's name (`Vault` when the link has none), or null when it isn't one
 */
fun parseAppJoinLink(link: String): JoinLink? {
    val trimmed = jsTrim(link)
    if (!trimmed.startsWith("oxidian://join?")) return null
    val query = try {
        queryOf(trimmed.substring(trimmed.indexOf('?') + 1))
    } catch (e: IllegalArgumentException) {
        // A broken `%` escape: not a link the server made.
        return null
    }
    val name = query["n"].orEmpty().ifEmpty { "Vault" }
    return joinTarget(query["s"].orEmpty(), query["v"].orEmpty(), query["c"].orEmpty(), name)
}

/**
 * @description Reads either shape of join link: the app's `oxidian://join?…`, or the join page's address.
 * @returns the target, or null when the text is neither (a pairing link, say)
 */
fun parseJoinLink(text: String): JoinLink? = parseAppJoinLink(text) ?: parseJoinUrl(text)

/**
 * @description The app's join link for a target (join.ts `appJoinLink`): how a Launch carries a link to the
 * webview, rebuilt from checked fields. A target without a vault name is written with `Vault`.
 */
fun appJoinLink(target: JoinLink): String {
    val enc = { value: String -> URLEncoder.encode(value, "UTF-8") }
    return "oxidian://join?s=${enc(target.server)}&v=${enc(target.vault)}&c=${enc(target.code)}&n=${enc(target.vaultName ?: "Vault")}"
}

private val UNSAFE_NAME = Regex("[<>:\"/\\\\|?*\\u0000-\\u001f\\u007f]")
private val JS_SPACES = Regex("[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")
private val LEADING_DOTS = Regex("^\\.+")
private val TRAILING_DOTS_SPACES = Regex("[. ]+\\z")
private val RESERVED = Regex("^(con|prn|aux|nul|com\\d|lpt\\d)(\\..*)?$", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))

/**
 * @description A folder name for a new vault, safe on Windows, macOS, Android and iOS (join.ts `vaultFolderName`):
 * no `<>:"/\|?*` or control characters, no leading dots, no trailing dots or spaces, not a reserved Windows name,
 * at most 80 characters. `Vault` when nothing usable is left.
 */
fun vaultFolderName(name: String): String {
    val tidy = jsTrim(name.replace(UNSAFE_NAME, " ").replace(JS_SPACES, " ")).replace(LEADING_DOTS, "")
    val cleaned = takeCharacters(tidy, 80).replace(TRAILING_DOTS_SPACES, "")
    return if (cleaned.isEmpty() || RESERVED.matches(cleaned)) "Vault" else cleaned
}

/**
 * @description The first `count` characters of `text`, counted as code points (as join.ts's `Array.from`), so an
 * emoji is kept or dropped whole; `String.take` counts UTF-16 units and can halve one.
 */
internal fun takeCharacters(text: String, count: Int): String =
    text.substring(0, text.offsetByCodePoints(0, minOf(count, text.codePointCount(0, text.length))))
