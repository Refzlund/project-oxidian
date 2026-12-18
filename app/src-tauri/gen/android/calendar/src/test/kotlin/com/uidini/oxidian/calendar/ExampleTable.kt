/*
    Loads the shared example table, packages/calendar/examples, the contract both the
    TypeScript engine (src/examples.test.ts) and this port must pass. Read in place,
    never copied; the build passes its directory as `calendar.examples`.

    examples.props.json holds each example's frontmatter already parsed by the server's
    reader, keyed by the frontmatter text: exactly what the app receives.

    property-names.json is the same contract for property-names.ts: its cases carry their
    properties as JSON already, so they need no sidecar.
*/
package com.uidini.oxidian.calendar

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** The example table and the properties of every frontmatter in it. */
object ExampleTable {
    private val dir: File by lazy {
        val path = System.getProperty("calendar.examples")
            ?: error("calendar.examples is not set; run the tests through Gradle (:calendar:test)")
        File(path).also { require(it.isDirectory) { "example directory missing: $it" } }
    }

    private val table: JSONObject by lazy { JSONObject(File(dir, "examples.json").readText()) }
    private val props: JSONObject by lazy { JSONObject(File(dir, "examples.props.json").readText()) }
    private val propertyNames: JSONObject by lazy { JSONObject(File(dir, "property-names.json").readText()) }
    private val emojiRanges: JSONObject by lazy { JSONObject(File(dir, "emoji-ranges.json").readText()) }

    /** emoji-ranges.json's table as `from, to` code-point pairs, in its order. */
    fun emojiRanges(): List<Int> {
        val ranges = emojiRanges.getJSONArray("ranges")
        return (0 until ranges.length()).flatMap { i -> ranges.getJSONArray(i).strings().map { it.removePrefix("U+").toInt(16) } }
    }

    /**
     * The examples of one section, each as a one-element array for JUnit's Parameterized runner.
     *
     * @param section - `events`, `reminders`, `rules` or `reminderTexts`
     * @param label - the field naming each test
     */
    fun section(section: String, label: String): List<Array<Any>> {
        val items: JSONArray = table.getJSONArray(section)
        return (0 until items.length()).map { i ->
            val example = items.getJSONObject(i)
            arrayOf<Any>(Example("${example.getString(label)} [#$i]", example))
        }
    }

    /** The cases of property-names.json, each as a one-element array for JUnit's Parameterized runner. */
    fun propertyNameCases(): List<Array<Any>> {
        val items = propertyNames.getJSONArray("cases")
        return (0 until items.length()).map { i ->
            val case = items.getJSONObject(i)
            arrayOf<Any>(Example("${case.getString("name")} [#$i]", case))
        }
    }

    /** property-names.json's settings section: one expected overrides object, and the value shapes that must all read to it. */
    fun propertyNameSettings(): JSONObject = propertyNames.getJSONObject("settings")

    /** How many cases property-names.json holds. */
    fun propertyNameCount(): Int = propertyNames.getJSONArray("cases").length()

    /** How many examples a section holds. */
    fun count(section: String): Int = table.getJSONArray(section).length()

    /**
     * The properties of one frontmatter text, as the server's reader parsed it.
     *
     * @throws IllegalStateException when the sidecar lacks it (run `bun scripts/props-sidecar.ts`)
     */
    fun propsOf(frontmatter: String): Map<String, Any?> {
        val obj = props.optJSONObject(frontmatter)
            ?: error("examples.props.json has no entry for: $frontmatter")
        return propsFromJsonObject(obj)
    }
}

/** One example; `name` labels the test. */
class Example(private val name: String, val json: JSONObject) {
    override fun toString(): String = name
}

/** A JSON array of strings as a list. */
fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
