/*
	──────────────────────────────
	   Mobile data: the choices
	──────────────────────────────
	Settings → Vault and sync → Mobile data: the stops of its three controls, their words, and the line saying what
	network the phone is on. Pure, so `mobile-data.test.ts` checks them; the page and its state only read them.

	→ KEY: the plugin's Sync settings offer EXACTLY these stops (round-2 contract, section C), and both write the same
	  file. Change them on both sides together.
	→ KEY: bytes are decimal (1 MB is 1,000,000), as Kotlin's mobiledata/MobileDataSettings.kt and the plugin count.
	→ A value the other side wrote that isn't on a stop is kept as it is and shown at its nearest stop; it changes only
	  when the person moves that control.
*/

import type { MobileDataLimits, MobileDataSettings, MobileDataView } from '#lib/native/contract.ts'

/** One megabyte, decimal. */
export const MB = 1_000_000

/** The size slider's stops, left to right: never, sizes, always. */
export const SIZE_STOPS: readonly MobileDataLimits['maxFileBytes'][] = ['never', 1 * MB, 5 * MB, 10 * MB, 25 * MB, 50 * MB, 100 * MB, 250 * MB, 'always']

/** "Max per hour"'s choices. */
export const HOURLY_STOPS: readonly MobileDataLimits['bytesPerHour'][] = [0, 50 * MB, 100 * MB, 200 * MB, 500 * MB, 1000 * MB, 'unlimited']

/** "Wait for Wi-Fi when more than N new files"'s choices. */
export const FILES_STOPS: readonly MobileDataLimits['waitAboveFiles'][] = [10, 25, 50, 100, 250, 500, 'never']

/** The settings nobody has changed (as Kotlin's `MobileDataSettings.DEFAULTS` and the plugin's). */
export const MOBILE_DATA_DEFAULTS: MobileDataSettings = {
	changedAt: 0,
	home: { maxFileBytes: 25 * MB, bytesPerHour: 200 * MB, waitAboveFiles: 100 },
	roaming: { maxFileBytes: 'never', bytesPerHour: 0, waitAboveFiles: 0 }
}

/** The two places, as the page names them. */
export const PLACES = [
	{ key: 'home', title: 'At home' },
	{ key: 'roaming', title: 'When travelling abroad' }
] as const

/** One of the two places. */
export type Place = (typeof PLACES)[number]['key']

/**
 * @description Where a value sits among its stops: a word at its own stop, a number at the stop nearest it (among the
 * numbers only, so a large size never reads as "always").
 * @param stops - a control's stops
 * @param value - the stored value
 * @example stopIndex(SIZE_STOPS, 30 * MB) === 4 // 25 MB
 */
export function stopIndex<T extends number | string>(stops: readonly T[], value: T): number {
	const exact = stops.indexOf(value)
	if (exact >= 0 || typeof value !== 'number') return Math.max(exact, 0)
	let best = -1
	for (const [i, stop] of stops.entries()) {
		if (typeof stop !== 'number') continue
		if (best < 0 || Math.abs(stop - value) < Math.abs((stops[best] as number) - value)) best = i
	}
	return Math.max(best, 0)
}

/** @description Bytes for people: "25 MB", "1 GB". */
export function bytesText(bytes: number): string {
	return bytes >= 1000 * MB ? `${bytes / (1000 * MB)} GB` : `${Math.round(bytes / MB)} MB`
}

/** @description The size control's words for a value: "Never", "25 MB", "Always". */
export function sizeText(value: MobileDataLimits['maxFileBytes']): string {
	if (value === 'never') return 'Never'
	if (value === 'always') return 'Always'
	return bytesText(value)
}

/** @description The size slider's short marks under its stops: "Never", "1" … "250", "Always" (MB above them). */
export const SIZE_MARKS: readonly string[] = SIZE_STOPS.map((stop) => (typeof stop === 'number' ? String(stop / MB) : sizeText(stop)))

/** @description "Max per hour"'s words: "None", "200 MB", "1 GB", "Unlimited". */
export function hourlyText(value: MobileDataLimits['bytesPerHour']): string {
	if (value === 'unlimited') return 'Unlimited'
	if (value === 0) return 'None'
	return bytesText(value)
}

/** @description "Wait for Wi-Fi"'s words: "100 files", "Never". */
export function filesText(value: MobileDataLimits['waitAboveFiles']): string {
	return value === 'never' ? 'Never' : `${value} files`
}

/**
 * @description One place's limits in a line, for the Vault and sync row: what syncs on mobile data.
 * @example limitsLine(MOBILE_DATA_DEFAULTS.home) === 'Files up to 25 MB · 200 MB an hour'
 */
export function limitsLine(limits: MobileDataLimits): string {
	if (limits.maxFileBytes === 'never' || limits.bytesPerHour === 0) return 'Nothing on mobile data'
	const size = limits.maxFileBytes === 'always' ? 'Files of any size' : `Files up to ${bytesText(limits.maxFileBytes)}`
	const hour = limits.bytesPerHour === 'unlimited' ? 'no hourly limit' : `${bytesText(limits.bytesPerHour)} an hour`
	return `${size} · ${hour}`
}

/** @description The network line at the top of the page: "Mobile data · at home", "Roaming", "Wi-Fi" or "No connection". */
export function networkText(network: MobileDataView['network']): string {
	switch (network) {
		case 'mobile':
			return 'Mobile data · at home'
		case 'roaming':
			return 'Roaming'
		case 'wifi':
			return 'Wi-Fi'
		case 'offline':
			return 'No connection'
	}
}

/**
 * @description Which place's limits apply now: abroad's while roaming, home's otherwise (on Wi-Fi neither limits
 * anything, so home's is shown as the one that would).
 */
export function placeNow(network: MobileDataView['network']): Place {
	return network === 'roaming' ? 'roaming' : 'home'
}

/**
 * @description The settings with one control of one place changed; everything else as it was (an off-stop value the
 * other side wrote stays).
 */
export function withChange<K extends keyof MobileDataLimits>(settings: MobileDataSettings, place: Place, key: K, value: MobileDataLimits[K]): MobileDataSettings {
	return { ...settings, [place]: { ...settings[place], [key]: value } }
}
