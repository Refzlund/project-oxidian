package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.core.Api
import com.uidini.oxidian.companion.core.ApiError
import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Pairing
import com.uidini.oxidian.companion.core.createInvite
import com.uidini.oxidian.companion.core.str
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL

/*
	──────────────────────────────
	   The server's install routes
	──────────────────────────────
	A fresh code for the phone's vault (`POST invites {kind:'device'}`), and reading the vault with that code before
	anything has claimed it: `presync/<code>/snapshot`, `presync/<code>/notes/texts`, `presync/<code>/chunks/<hash>`,
	under `/api/vaults/<vault>/`, signed in as the phone (Core's session). The server answers as a FULL device of the
	phone's person would be answered, and never uses the code up: only the plugin's claim does.

	→ KEY: the code is in these addresses, so they never follow a redirect (the code and the session token never reach
	  another address), and an error carries only the server's word and status: a cause that might quote the address
	  is replaced by its class name.
	→ KEY: an older server has no presync routes (404) and no step-up keys (core/StepUpKey.kt `ensureRegistered`): the
	  caller then installs only the ready vault, as before, and the plugin downloads the files.
*/

/** The server can't do this yet: no presync routes, or no step-up keys (so no invites from a phone). */
class OlderServer : Exception("the server is older than the phone's install")

/** The routes, for the pairing the install is for. */
class PresyncApi(private val pairing: Pairing) {
    private val base = "${pairing.server.trimEnd('/')}/api/vaults/${pairing.vaultId}/"

    /**
     * @description A new single-use code for another device of this phone's person (`POST invites {kind:'device'}`),
     * with the step-up signature the identity check just made (core/StepUpKey.kt).
     * @param vaultName - the vault's folder name, which the ready vault's folder is named after
     * @param stepUp - `{at, signature}` over `oxidian/step-up/v1/<vault>/<device>/device/<at>`
     * @throws OlderServer for `bad-request` (400: a server half-way through a deploy refuses a phone's invite so)
     * @throws CompanionException `forbidden` when the server refuses the signature (most often the phone's clock)
     * @throws ApiError for anything else
     */
    fun makeCode(vaultName: String?, stepUp: JSONObject): String = try {
        createInvite("device", stepUp, vaultName)
    } catch (e: ApiError) {
        if (e.status == 400) throw OlderServer()
        throw e
    }

    /**
     * @description Every file the person may see, by the unused code (`presync/<code>/snapshot`).
     * @throws OlderServer for a server without presync (404, or 400 half-way through a deploy)
     * @throws ApiError `invite-used` (409: the code is used, expired or cancelled) and any other refusal
     */
    fun snapshot(code: String): List<FileMeta> {
        val json = try {
            signed { token -> json(request("GET", "presync/$code/snapshot", token, null)) }
        } catch (e: ApiError) {
            // The route itself is missing; every other refusal of a known route has its own word.
            if (e.status == 404 || e.status == 400) throw OlderServer()
            throw e
        }
        return try {
            parseSnapshot(json)
        } catch (e: MalformedAnswer) {
            throw ApiError("server-error", 200, cause = e)
        }
    }

    /**
     * @description Up to `NOTE_IDS_BATCH` notes' texts (`presync/<code>/notes/texts`).
     * @throws ApiError as `snapshot`
     */
    fun noteTexts(code: String, ids: List<String>): NoteTexts {
        require(ids.size in 1..NOTE_IDS_BATCH) { "1 to $NOTE_IDS_BATCH ids a request" }
        val body = JSONObject().put("ids", JSONArray(ids))
        val json = signed { token -> json(request("POST", "presync/$code/notes/texts", token, body)) }
        return try {
            parseNoteTexts(json)
        } catch (e: MalformedAnswer) {
            throw ApiError("server-error", 200, cause = e)
        }
    }

    /**
     * @description Streams one chunk into `sink` (`presync/<code>/chunks/<hash>`), refusing past `expected` bytes.
     * @returns how many bytes were written (the caller checks size and hash)
     * @throws ApiError as `snapshot`; `server-error` for a chunk longer than listed
     * @throws SinkFailed when writing to `sink` fails (the storage, not the server)
     */
    fun chunk(code: String, hash: String, expected: Long, sink: OutputStream): Long {
        require(isChunkHash(hash)) { "a chunk hash that isn't one" }
        return signed { token ->
            val connection = request("GET", "presync/$code/chunks/$hash", token, null)
            try {
                connection.inputStream.use { input ->
                    val buffer = ByteArray(64 * 1024)
                    var written = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        written += n
                        if (written > minOf(expected, CHUNK_MAX)) throw ApiError("server-error", 200)
                        try {
                            sink.write(buffer, 0, n)
                        } catch (e: IOException) {
                            throw SinkFailed(e)
                        }
                    }
                    written
                }
            } catch (e: IOException) {
                throw ApiError("offline", 0, cause = IOException(e.javaClass.simpleName))
            } finally {
                connection.disconnect()
            }
        }
    }

    /**
     * @description A small blob's bytes, in memory, each chunk checked (Oxidian's manifest, read for its version before
     * anything is written). Null when it is larger than `max`, or its chunks aren't the listed ones.
     * @throws ApiError as `chunk`
     */
    fun blobBytes(code: String, meta: FileMeta, max: Long = 1L shl 20): ByteArray? {
        if (meta.size > max || !chunksMatch(meta) || meta.chunks.any { !isChunkHash(it.hash) }) return null
        val whole = ByteArrayOutputStream()
        for (ref in meta.chunks) {
            val part = ByteArrayOutputStream()
            chunk(code, ref.hash, ref.size, part)
            val bytes = part.toByteArray()
            if (bytes.size.toLong() != ref.size || sha256Hex(bytes) != ref.hash) return null
            whole.write(bytes)
        }
        return whole.toByteArray()
    }

    /** @description `bundle`'s request and frames, read as they stream in. */
    internal fun bundleFrames(code: String, hashes: List<String>): List<Frame> {
        val body = JSONObject().put("hashes", JSONArray(hashes))
        return signed { token ->
            val connection = request("POST", "presync/$code/chunks/bundle", token, body)
            try {
                connection.inputStream.buffered(64 * 1024).use { readFrames(it, hashes) }
            } catch (e: MalformedAnswer) {
                throw ApiError("server-error", 200)
            } catch (e: IOException) {
                throw ApiError("offline", 0, cause = IOException(e.javaClass.simpleName))
            } finally {
                connection.disconnect()
            }
        }
    }

    /** @description Runs a signed-in call (Core signs in again once on `unauthorized`). */
    private fun <T> signed(block: (String) -> T): T = Core.signedIn { _, token -> block(token) }

    /**
     * @description Opens one request and checks its status: a 2xx connection is returned open (the caller reads and
     * disconnects it); anything else is read for the server's error word and thrown.
     * @throws ApiError for anything but a 2xx answer
     */
    private fun request(method: String, route: String, token: String, body: JSONObject?): HttpURLConnection {
        val connection = try {
            URL(base + route).openConnection() as HttpURLConnection
        } catch (e: IOException) {
            throw ApiError("offline", 0, cause = IOException(e.javaClass.simpleName))
        }
        try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = method
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.useCaches = false
            connection.setRequestProperty("accept", "application/json")
            connection.setRequestProperty("x-oxidian-protocol", Api.PROTOCOL_VERSION.toString())
            connection.setRequestProperty("authorization", "Bearer $token")
            if (body != null) {
                val bytes = body.toString().toByteArray(Charsets.UTF_8)
                connection.doOutput = true
                connection.setRequestProperty("content-type", "application/json")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            if (status in 200..299) return connection
            val text = connection.errorStream?.use { String(it.readBytes(), Charsets.UTF_8) }.orEmpty()
            connection.disconnect()
            val word = try {
                JSONObject(text).str("error")
            } catch (e: JSONException) {
                // RECOVER: not one of the server's own answers (a proxy's page): named by its status below.
                null
            }
            throw ApiError(word ?: if (status == 429) "rate-limited" else if (status == 404) "not-found" else "server-error", status)
        } catch (e: IOException) {
            connection.disconnect()
            throw ApiError("offline", 0, cause = IOException(e.javaClass.simpleName))
        }
    }

    /** @description Reads a 2xx answer as a JSON object, then closes it. */
    private fun json(connection: HttpURLConnection): JSONObject = try {
        val text = connection.inputStream.use(InputStream::readBytes).toString(Charsets.UTF_8)
        JSONObject(text)
    } catch (e: IOException) {
        throw ApiError("offline", 0, cause = IOException(e.javaClass.simpleName))
    } catch (e: JSONException) {
        throw ApiError("server-error", 200)
    } finally {
        connection.disconnect()
    }
}

/** The server has no bundle route (an older one answers 404 or 400): chunks come one request each. */
class NoBundles : Exception("the server sends no bundles")

/**
 * @description Reads chunks in one request (`POST presync/<code>/chunks/bundle`, Batches.kt): one frame per hash, in
 * order; an absent one (beyond the server's 16 MiB, or unreadable) is asked for again by the caller.
 * @param hashes - 1 to `BUNDLE_HASHES` distinct chunk hashes
 * @throws NoBundles for an older server; ApiError for a refusal, the connection (`offline`) or a malformed answer
 */
fun PresyncApi.bundle(code: String, hashes: List<String>): List<Frame> {
    require(hashes.size in 1..BUNDLE_HASHES && hashes.all(::isChunkHash)) { "1 to $BUNDLE_HASHES chunk hashes" }
    return try {
        bundleFrames(code, hashes)
    } catch (e: ApiError) {
        if (e.status == 404 || e.status == 400) throw NoBundles()
        throw e
    }
}

/** Writing a downloaded chunk to the storage failed: the file is given up, the server is not to blame. */
class SinkFailed(cause: IOException) : Exception("couldn't write a download", cause)
