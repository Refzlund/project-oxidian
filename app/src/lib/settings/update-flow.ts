/*
	──────────────────────────────
	   Updates when the app opens
	──────────────────────────────
	The owner's rules, apart from the screens so `update-flow.test.ts` checks them:
	  • When the app opens (a cold start, and every return to the front), it checks for an update, at most once every
	    `CHECK_EVERY_MS`, while "Check for update when opening the app" is on.
	  • A newer version is offered straight away ("Update Oxidian from 0.2.2 to 0.3.0", Install now / Later) while "Ask
	    to update immediately" is on: once per version per app start ("Later" quiets it until the next cold start).
	  • Either way the menu (☰) offers it as a row, and its button carries the dot until the menu is opened once.
	The Google Play build knows only the newer version's code: "Update Oxidian to the latest version".
*/

import type { UpdateInfo } from '../native/contract'
import { progressText } from './updates'

/** The least time between two checks when the app opens. */
export const CHECK_EVERY_MS = 20 * 60_000

/**
 * @description Whether opening the app checks for an update now.
 * @param on - "Check for update when opening the app"
 * @param lastAt - when the last such check ran (ms), or null
 */
export function checkDue(on: boolean, lastAt: number | null, now: number): boolean {
	if (!on) return false
	// A clock set back counts as due, not as checked for ever.
	return lastAt === null || now < lastAt || now - lastAt >= CHECK_EVERY_MS
}

/** @description What tells one newer version from another: its name, or Play's code. Null when nothing is newer. */
export function updateKey(info: UpdateInfo | null): string | null {
	const latest = info?.latest
	if (!latest) return null
	return latest.version ?? `code:${latest.versionCode ?? '?'}`
}

/** @description The offer's words: "Update Oxidian from 0.2.2 to 0.3.0", or without a name (Play) "… to the latest version". */
export function updateTitle(info: UpdateInfo | null): string | null {
	const latest = info?.latest
	if (!info || !latest) return null
	return latest.version ? `Update Oxidian from ${info.current} to ${latest.version}` : 'Update Oxidian to the latest version'
}

/**
 * @description The menu row's words: the offer, how far its download is, or "Restart to update" once Play has it.
 * @param progress - the download under way, or null
 */
export function updateRowText(info: UpdateInfo | null, progress: { received: number; total: number } | null): string | null {
	if (!info?.latest && !info?.ready) return null
	if (info.ready) return 'Restart to update'
	if (progress) return progressText(progress)
	if (info.downloading) return 'Downloading the update…'
	return updateTitle(info)
}

/**
 * @description Whether the offer is shown straight away: something newer, "Ask to update immediately" on, and not yet
 * shown for that version since the app started.
 * @param shown - the versions already offered (or put off) since the app started
 */
export function promptDue(info: UpdateInfo | null, ask: boolean, shown: ReadonlySet<string>): boolean {
	const key = updateKey(info)
	return ask && key !== null && !info?.ready && !info?.downloading && !shown.has(key)
}

/**
 * @description Whether the offer may be shown here: never over the vault install, joining or pairing (whose own main
 * button is "Install" or similar), nor while a vault install is picked, waiting or running. The menu row stays.
 * @param path - the screen's address
 * @param installPhase - the vault install's phase, or null when unknown
 */
export function promptAllowed(path: string, installPhase: string | null): boolean {
	if (path.startsWith('/vault/install') || path === '/join' || path === '/pair') return false
	return installPhase !== 'confirm' && installPhase !== 'waiting' && installPhase !== 'running'
}

/**
 * @description Whether a progress event ends Google Play's download: all of it arrived (then "Restart to update"), or
 * (0, 0), which Play's failed or cancelled download sends; either way the row drops its percentage and asks again.
 */
export function playProgressEnds(progress: { received: number; total: number }): boolean {
	return (progress.total > 0 && progress.received >= progress.total) || (progress.total === 0 && progress.received === 0)
}

/** @description Whether the menu button's dot shows for the update: one is offered, and the menu wasn't opened since. */
export function updateDot(info: UpdateInfo | null, seenKey: string | null): boolean {
	const key = info?.ready ? `ready:${updateKey(info) ?? ''}` : updateKey(info)
	return key !== null && key !== seenKey
}

/** @description The key the dot was seen for: what `updateDot` compares (a ready update shows the dot once more). */
export function dotKey(info: UpdateInfo | null): string | null {
	return info?.ready ? `ready:${updateKey(info) ?? ''}` : updateKey(info)
}
