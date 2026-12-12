package com.uidini.oxidian.companion.core

import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test

class LaunchTest {
    /** JSON equality (the test classpath's org.json doesn't keep key order). */
    private fun same(expected: String, actual: org.json.JSONObject?) {
        assertTrue("expected $expected, got $actual", actual != null && plain(org.json.JSONObject(expected)) == plain(actual))
    }

    @Test
    fun keepsEveryContractShape() {
        same("""{"to":"day","day":"2026-12-09"}""", parseLaunch("""{"to":"day","day":"2026-12-09"}"""))
        same("""{"to":"event","fileId":"abc_1","original":null}""", parseLaunch("""{"to":"event","fileId":"abc_1"}"""))
        same("""{"to":"event","fileId":"abc_1","original":"2026-12-09"}""", parseLaunch("""{"to":"event","fileId":"abc_1","original":"2026-12-09"}"""))
        same("""{"to":"new","day":null}""", parseLaunch("""{"to":"new","day":null}"""))
        same("""{"to":"write","day":"2026-12-09"}""", parseLaunch("""{"to":"write","day":"2026-12-09"}"""))
        same("""{"to":"pick-note","widgetId":42}""", parseLaunch("""{"to":"pick-note","widgetId":42}"""))
        same("""{"to":"widget-settings","widgetId":7}""", parseLaunch("""{"to":"widget-settings","widgetId":7,"extra":1}"""))
        same("""{"to":"note","fileId":"n1"}""", parseLaunch("""{"to":"note","fileId":"n1"}"""))
    }

    @Test
    fun dropsFieldsTheContractDoesntHave() {
        same("""{"to":"day","day":"2026-12-09"}""", parseLaunch("""{"to":"day","day":"2026-12-09","evil":"<script>"}"""))
    }

    @Test
    fun refusesAnythingElse() {
        assertNull(parseLaunch(null))
        assertNull(parseLaunch("not json"))
        assertNull(parseLaunch("""{"to":"settings"}"""))
        assertNull(parseLaunch("""{"to":"day","day":"tomorrow"}"""))
        assertNull(parseLaunch("""{"to":"event","fileId":"../x"}"""))
        assertNull(parseLaunch("""{"to":"event","fileId":"a","original":"x"}"""))
        assertNull(parseLaunch("""{"to":"pick-note","widgetId":0}"""))
        assertNull(parseLaunch("""{"to":"widget-settings","widgetId":-1}"""))
    }

    @Test
    fun aJoinLinkOpensTheJoinScreenRebuiltFromItsFields() {
        val link = "oxidian://join?s=https%3A%2F%2Fsync.example.com%2F&v=home&c=AbCd1234efGH&n=Family&evil=1"
        same(
            """{"to":"join","link":"oxidian://join?s=https%3A%2F%2Fsync.example.com&v=home&c=AbCd1234efGH&n=Family"}""",
            launchOf(null, link),
        )
        // A tap's own Launch wins over the address.
        same("""{"to":"day","day":"2026-12-09"}""", launchOf("""{"to":"day","day":"2026-12-09"}""", link))
        // Anything else at the address is ignored: a pairing link, a broken join link, a web page.
        assertNull(launchOf(null, "oxidian://pair?s=https%3A%2F%2Fa.b&v=v&c=c"))
        assertNull(launchOf(null, "oxidian://join?s=javascript%3Aalert(1)&v=home&c=AbCd1234efGH"))
        assertNull(launchOf(null, "https://sync.example.com/join/home/AbCd1234efGH"))
        assertNull(launchOf(null, null))
    }

    @Test
    fun buildersMakeWhatTheParserAccepts() {
        for (launch in listOf(Launches.day("2026-01-02"), Launches.event("f", null), Launches.new(null), Launches.write("2026-01-02"), Launches.pickNote(3), Launches.widgetSettings(3), Launches.note("f"))) {
            same(launch.toString(), parseLaunch(launch.toString()))
        }
    }
}
