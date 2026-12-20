/*
	──────────────────────────────
	   Mobile data, on this phone
	──────────────────────────────
	The plugin's half of the mobile-data limits (sync-client mobile-data.ts does the limiting): it reads and writes
	the person's limits (`MOBILE_DATA_FILE`, which the phone app writes too), reads the network the app last saw
	(`NETWORK_FILE`), and tells the engine which network the phone is on (`Ports.network`).

	→ KEY: the phone's own network report is `navigator.connection.type === 'cellular'` (Android's WebView); the app's
	  file adds whether it is metered and whether it is abroad, which a WebView can't tell.
	→ GOTCHA: iOS's WebView has no `navigator.connection`: without the app's file an iPhone is never seen on mobile
	  data, so nothing is limited there.
*/

import {
	MOBILE_DATA_FILE,
	MOBILE_MB,
	mobileDataText,
	NETWORK_FILE,
	NETWORK_STALE_MS,
	parseMobileData,
	parseNetworkFile,
	type MobileDataLimits,
	type MobileDataSettings,
	type NetworkFile
} from '@oxidian/protocol'
import type { NetworkState } from '@oxidian/sync-client'

/** What of Obsidian's file adapter the mobile-data files need. */
export interface MobileDataAdapter {
	exists(path: string): Promise<boolean>
	read(path: string): Promise<string>
	write(path: string, data: string): Promise<void>
	mkdir(path: string): Promise<void>
}

/** The network as the engine is told it, and whether the app's word on it is too old to tell home from abroad. */
export interface NetworkNow extends NetworkState {
	/** On mobile data with the app's file older than `NETWORK_STALE_MS`: "Roaming unknown: open the Oxidian app". */
	stale: boolean
}

/**
 * @description Which network the phone is on, from its own report and the phone app's file: mobile data when the
 *   WebView says cellular or the app's recent file says metered; abroad as the app's recent file says. With no file
 *   (no app) never abroad; with a stale one on mobile data, abroad is unknown (the stricter limits hold).
 * @param cellular - `navigator.connection.type === 'cellular'`
 * @param file - `NETWORK_FILE` as read, or null when absent or unreadable
 * @param now - the time now, in ms
 */
export function networkNow(cellular: boolean, file: NetworkFile | null, now: number): NetworkNow {
	const recent = file && now - file.at <= NETWORK_STALE_MS ? file : null
	const mobile = cellular || !!recent?.metered
	if (!file || !mobile) return { mobile, roaming: false, stale: false }
	if (recent) return { mobile, roaming: recent.roaming, stale: false }
	return { mobile, roaming: false, roamingUnknown: true, stale: true }
}

/**
 * @description The person's limits on this phone, as `MOBILE_DATA_FILE` holds them (the defaults when it's absent).
 * @throws what the adapter throws reading it (the engine keeps the limits it had, and reports it)
 */
export async function readMobileData(adapter: Pick<MobileDataAdapter, 'exists' | 'read'>): Promise<MobileDataSettings> {
	return parseMobileData((await adapter.exists(MOBILE_DATA_FILE)) ? await adapter.read(MOBILE_DATA_FILE) : null)
}

/**
 * @description Writes the person's new limits, stamped `changedAt: now` so they win over an older file the phone app
 *   wrote (and the app's newer ones win over these).
 * @returns the settings as written
 * @throws what the adapter throws
 */
export async function writeMobileData(adapter: MobileDataAdapter, settings: Pick<MobileDataSettings, 'home' | 'roaming'>, now: number): Promise<MobileDataSettings> {
	const written: MobileDataSettings = { v: 1, changedAt: now, home: settings.home, roaming: settings.roaming }
	if (!(await adapter.exists('.oxidian'))) await adapter.mkdir('.oxidian')
	await adapter.write(MOBILE_DATA_FILE, mobileDataText(written))
	return written
}

/**
 * @description The phone app's last word on the network (`NETWORK_FILE`), or null when there is none or it can't be
 *   read as one.
 * @throws what the adapter throws reading it
 */
export async function readNetworkFile(adapter: Pick<MobileDataAdapter, 'exists' | 'read'>): Promise<NetworkFile | null> {
	return (await adapter.exists(NETWORK_FILE)) ? parseNetworkFile(await adapter.read(NETWORK_FILE)) : null
}

/** A size in the settings' words: whole MB below a GB, GB from there ("1 GB", "250 MB"). */
function megabytes(bytes: number): string {
	if (bytes >= 1000 * MOBILE_MB) return `${+(bytes / (1000 * MOBILE_MB)).toFixed(2)} GB`
	return `${+(bytes / MOBILE_MB).toFixed(2)} MB`
}

/** @description The largest file that syncs on mobile data, as the slider says it. */
export function sizeLabel(value: MobileDataLimits['maxFileBytes']): string {
	return value === 'never' ? 'Never' : value === 'always' ? 'Always' : `Up to ${megabytes(value)}`
}

/** @description The hourly cap, as its menu says it. */
export function hourLabel(value: MobileDataLimits['bytesPerHour']): string {
	return value === 'unlimited' ? 'Unlimited' : value === 0 ? 'None' : megabytes(value)
}

/** @description How many new files may go before they wait for Wi-Fi, as its menu says it. */
export function filesLabel(value: MobileDataLimits['waitAboveFiles']): string {
	return value === 'never' ? 'Never wait' : `More than ${value}`
}

/**
 * @description The status line for files waiting on mobile data, or null when none waits.
 * @param waiting - the engine's `waitingForWifi()` reasons
 */
export function waitingText(waiting: Iterable<'size' | 'hour' | 'files'>): string | null {
	const reasons = [...waiting]
	if (!reasons.length) return null
	const files = reasons.length === 1 ? '1 file waits' : `${reasons.length} files wait`
	// Only the hour's cap ends without Wi-Fi: said so when it's all that holds them.
	if (reasons.every((r) => r === 'hour')) return `${files} until this hour's mobile data for sync has room, or for Wi-Fi.`
	return `${files} for Wi-Fi (your mobile-data limits).`
}
