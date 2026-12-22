package com.uidini.oxidian.companion.mobiledata

/**
 * @description Whether "Install your vault" may default to mobile data on a metered network: the download fits the
 * mobile-data limits for where the phone is (roaming's abroad). Otherwise "Install on Wi-Fi" is the default, and the
 * person's "Use mobile data" still overrides.
 *
 * The download must be no bigger than the largest file allowed (the whole vault is treated as one download, as the
 * owner's "max file size" slider reads), no bigger than an hour's allowance, and bring no more attachment files than
 * the "wait for Wi-Fi" count.
 * → KEY: an unknown size or count (no code to read the vault's list with yet, an older server) is NOT a fit: the
 *   install then defaults to Wi-Fi as it did before these settings.
 * @param limits - the limits that apply now (`MobileDataSettings.limitsFor(roaming)`)
 * @param estimateBytes - the attachments' bytes to download, or null when unknown
 * @param newFiles - the attachment files to download, or null when unknown
 * @example installFitsMobileData(MobileDataSettings.HOME_DEFAULTS, 20 * MB, 40) == true
 */
fun installFitsMobileData(limits: Limits, estimateBytes: Long?, newFiles: Int?): Boolean {
    if (estimateBytes == null || newFiles == null) return false
    val sizeFits = when (val cap = limits.maxFile) {
        FileCap.Never -> false
        FileCap.Always -> true
        is FileCap.Bytes -> estimateBytes <= cap.bytes
    }
    val hourFits = limits.bytesPerHour?.let { estimateBytes <= it } ?: true
    val countFits = limits.waitAboveFiles?.let { newFiles <= it } ?: true
    return sizeFits && hourFits && countFits
}
