package com.uidini.oxidian.companion.vault.install

import java.text.NumberFormat
import java.util.Locale

/*
	──────────────────────────────
	   Install your vault: what the person chooses and sees
	──────────────────────────────
	The confirm screen's buttons, the network the download waits for, and the progress line the checklist and the
	notification show. Pure, so `InstallChoicesTest` checks them; the job and the screens only read them.

	→ KEY: "metered" is Android's NET_CAPABILITY_NOT_METERED, not "is Wi-Fi": a phone's hotspot is Wi-Fi and metered,
	  and a cable or an unmetered mobile plan isn't Wi-Fi.
*/

/** The network the person chose for the download. */
enum class NetworkChoice(
    /** The word the contract uses. */
    val word: String,
) {
    /** Wait for an unmetered network (Wi-Fi, as people say). */
    WIFI("wifi"),

    /** Use whatever network there is, mobile data included. */
    MOBILE("mobile");

    companion object {
        /** @description The choice a word names; Wi-Fi for anything else, the safe default. */
        fun of(word: String?): NetworkChoice = if (word == MOBILE.word) MOBILE else WIFI
    }
}

/** The network a download job needs before it may run. */
enum class NeededNetwork {
    /** An unmetered network. */
    UNMETERED,

    /** Any network that reaches the internet. */
    ANY,
}

/** @description The network the job waits for: unmetered unless the person chose mobile data. */
fun neededNetwork(choice: NetworkChoice): NeededNetwork = if (choice == NetworkChoice.MOBILE) NeededNetwork.ANY else NeededNetwork.UNMETERED

/**
 * @description The confirm screen's buttons, the default first: on an unmetered network one, Install; on a metered
 * one (or none), "Install on Wi-Fi", which waits, and "Use mobile data", the default only when the download fits the
 * mobile-data limits (mobiledata/InstallFit.kt). Either way the person may tap the other.
 * @param metered - the phone's network now is metered, or there is none
 * @param fitsMobileData - the download fits the mobile-data limits that apply now
 */
fun confirmChoices(metered: Boolean, fitsMobileData: Boolean = false): List<NetworkChoice> = when {
    !metered -> listOf(NetworkChoice.WIFI)
    fitsMobileData -> listOf(NetworkChoice.MOBILE, NetworkChoice.WIFI)
    else -> listOf(NetworkChoice.WIFI, NetworkChoice.MOBILE)
}

/**
 * @description Megabytes for people: decimal (as Android's own storage screens count), whole above 10 MB, one decimal
 * below, and never "0" for something that isn't empty.
 */
fun megabytes(bytes: Long, locale: Locale = Locale.getDefault()): String {
    val mb = bytes / 1_000_000.0
    val format = NumberFormat.getNumberInstance(locale).apply {
        maximumFractionDigits = if (mb < 10) 1 else 0
        minimumFractionDigits = 0
    }
    return when {
        bytes <= 0 -> "0"
        mb < 0.1 -> format.format(0.1)
        else -> format.format(mb)
    }
}

/**
 * @description The files step's progress: "1,240 of 3,100 files · 180 of 340 MB". Only files when no attachment
 * bytes are planned (notes count no bytes, as the plugin's progress does).
 * @param locale - the grouping and decimal marks (the phone's own by default)
 */
fun progressText(filesDone: Int, filesTotal: Int, bytesDone: Long, bytesTotal: Long, locale: Locale = Locale.getDefault()): String {
    val count = NumberFormat.getIntegerInstance(locale)
    val files = "${count.format(filesDone)} of ${count.format(filesTotal)} files"
    if (bytesTotal <= 0) return files
    // Both sides on one scale, so "0.4 of 340 MB" never shows a done part rounded more finely than the whole.
    val done = if (bytesTotal / 1_000_000.0 >= 10) count.format(Math.round(bytesDone / 1_000_000.0)) else megabytes(bytesDone, locale)
    return "$files · $done of ${megabytes(bytesTotal, locale)} MB"
}

/** @description How far the files step is, out of 100, for the notification's bar: by bytes when there are any, else by files. */
fun progressPercent(filesDone: Int, filesTotal: Int, bytesDone: Long, bytesTotal: Long): Int = when {
    bytesTotal > 0 -> ((bytesDone.coerceIn(0, bytesTotal) * 100) / bytesTotal).toInt()
    filesTotal > 0 -> (filesDone.coerceIn(0, filesTotal) * 100) / filesTotal
    else -> 0
}
