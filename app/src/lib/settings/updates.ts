/*
	──────────────────────────────
	   The updater's words
	──────────────────────────────
	What Settings says about updates (the free APK only), worked out from the native side's
	`UpdateInfo`. Pure, so the wording is tested without a phone; the state and the calls live in
	`updates.svelte.ts`.
*/

import type { UpdateInfo } from '../native/contract'

/** A line of the Updates section, and how it is shown. */
export interface UpdateLine {
	text: string
	/** `available` is drawn as the section's call to action. */
	tone: 'normal' | 'available' | 'warning'
}

/** @description A size in megabytes, one decimal ("18.4 MB"). */
export function sizeText(bytes: number): string {
	return `${(bytes / 1_000_000).toFixed(1)} MB`
}

/**
 * @description The Updates section's status, the line under "Version …".
 * @param info - the updater's answer, or null while the first check runs
 */
export function updateLine(info: UpdateInfo | null): UpdateLine {
	if (!info) return { text: 'Checking for updates…', tone: 'normal' }
	if (info.ready) return { text: 'The update is downloaded: restart the app to install it', tone: 'available' }
	if (info.latest) {
		const size = info.latest.size > 0 ? ` (${sizeText(info.latest.size)})` : ''
		return { text: info.latest.version ? `Version ${info.latest.version} is available${size}` : `A newer version is available${size}`, tone: 'available' }
	}
	if (info.error === 'unavailable') return { text: 'Google Play’s updates can’t be reached on this phone', tone: 'warning' }
	if (info.error === 'offline') return { text: 'Couldn’t check: the phone is offline, or GitHub can’t be reached', tone: 'warning' }
	if (info.error === 'bad-release') return { text: 'The latest release on GitHub can’t be installed by the app (it lacks its APK or checksum). Try again later.', tone: 'warning' }
	if (info.checkedAt === null) return { text: 'Not checked yet', tone: 'normal' }
	return { text: 'You have the latest version', tone: 'normal' }
}

/**
 * @description The download's progress in words ("Downloading… 45%", or the megabytes so far when the size
 * isn't known).
 */
export function progressText(progress: { received: number; total: number }): string {
	if (progress.total > 0) return `Downloading… ${Math.min(100, Math.floor((progress.received / progress.total) * 100))}%`
	return `Downloading… ${sizeText(progress.received)}`
}

/** @description Plain words for a refused install, from the native side's error message (already written for people). */
export function installErrorText(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error)
	// The bridge writes "installUpdate: [<code>] - <message>"; the message is already written for people.
	return message.replace(/^installUpdate:\s*/, '').replace(/^\[[\w-]+\]\s*-\s*/, '').trim() || 'The update couldn’t be installed.'
}
