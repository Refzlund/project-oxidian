package com.uidini.oxidian.companion.core

import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * An answer from the server that isn't a success, as one of the server's error codes (`unauthorized`,
 * `revoked`, `changed`, `not-found`, …) or one of ours: `offline` (no connection), `server-error`,
 * `rate-limited`.
 */
class ApiError(
    /** The error code: the server's `error` field, or one the client names for an answer without one. */
    val code: String,
    /** The HTTP status; 0 when the server was never reached. */
    val status: Int,
    /** The whole error answer (for `changed`, its `current` values), or null. */
    val body: JSONObject? = null,
    cause: Throwable? = null,
) : Exception("server answered $code ($status)", cause) {
    /**
     * True when the same request may work later unchanged: no connection, the server's own trouble, or its
     * request limit. Everything else (refused, not found, changed) will fail the same way again.
     */
    val retryable: Boolean get() = code == "offline" || code == "server-error" || code == "rate-limited"
}

/**
 * The server's HTTP routes this app uses, under `<server>/api/vaults/<vault>/`. One instance per pairing.
 *
 * → KEY: every call blocks; callers run it on `Dispatchers.IO` (the plugin and the worker both do).
 * → The protocol version header makes an incompatible server answer `outdated-client` rather than
 *   something this app would misread.
 */
class Api(server: String, private val vaultId: String) {
    private val base = "${server.trimEnd('/')}/api/vaults/$vaultId/"

    /**
     * @description One request.
     * @param method - `GET`, `POST` or `DELETE`
     * @param route - the route under the vault, such as `session` or `subscriptions/cal`
     * @param body - the JSON body (POST), or null
     * @param token - a session token, sent as a bearer token; null before sign-in
     * @returns the answer's JSON object
     * @throws ApiError for anything but a 2xx JSON answer
     */
    fun call(method: String, route: String, body: JSONObject? = null, token: String? = null): JSONObject = request(method, base + route, body, token)

    companion object {
        /** `PROTOCOL_VERSION` in packages/protocol. */
        const val PROTOCOL_VERSION = 1

        /** @description A query parameter value, URL-encoded. */
        fun query(value: String): String = URLEncoder.encode(value, "UTF-8")

        /**
         * @description One request to any of the server's JSON routes (`call` for those under the vault; the join
         * page's `/join/<vault>/<code>/info` before the phone has a pairing).
         * @param url - the whole address
         * @returns the answer's JSON object
         * @throws ApiError for anything but a 2xx JSON answer
         */
        fun request(method: String, url: String, body: JSONObject? = null, token: String? = null): JSONObject {
            val connection = try {
                URL(url).openConnection() as HttpURLConnection
            } catch (e: IOException) {
                throw ApiError("offline", 0, cause = e)
            }
            try {
                connection.requestMethod = method
                connection.connectTimeout = 15_000
                connection.readTimeout = 30_000
                connection.useCaches = false
                connection.setRequestProperty("accept", "application/json")
                connection.setRequestProperty("x-oxidian-protocol", PROTOCOL_VERSION.toString())
                if (token != null) connection.setRequestProperty("authorization", "Bearer $token")
                if (body != null) {
                    val bytes = body.toString().toByteArray(Charsets.UTF_8)
                    connection.doOutput = true
                    connection.setRequestProperty("content-type", "application/json")
                    connection.setFixedLengthStreamingMode(bytes.size)
                    connection.outputStream.use { it.write(bytes) }
                }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val text = stream?.use { String(it.readBytes(), Charsets.UTF_8) }.orEmpty()
                val json = try {
                    if (text.isBlank()) JSONObject() else JSONObject(text)
                } catch (e: JSONException) {
                    null
                }
                if (status in 200..299) return json ?: throw ApiError("server-error", status)
                val code = json?.str("error") ?: when {
                    // Not one of ours: Cloudflare's own pages (the request limit, its outages).
                    status == 429 -> "rate-limited"
                    else -> "server-error"
                }
                throw ApiError(code, status, json)
            } catch (e: IOException) {
                throw ApiError("offline", 0, cause = e)
            } finally {
                connection.disconnect()
            }
        }
    }
}
