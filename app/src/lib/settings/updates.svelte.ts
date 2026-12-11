/*
	──────────────────────────────
	   The updater's state
	──────────────────────────────
	The free APK's updates, for Settings and for the check when the app opens: the last answer from
	the native side, the download's progress, and the two actions. The Google Play build answers
	`enabled: false` and nothing here shows.

	→ The check when the app opens is the native side's daily one (`force: false`): it asks GitHub at
	  most once a day, and otherwise answers from what it found last.
*/

import { call, listen } from '../native/index'
import type { UpdateInfo } from '../native/contract'
import { notices } from '../notices.svelte'
import { installErrorText } from './updates'

/** The updater's state and actions (one, shared). */
class Updates {
	/** The last answer; null until the first check returns. */
	info = $state<UpdateInfo | null>(null)
	/** The download under way, in bytes; null when none is. */
	progress = $state<{ received: number; total: number } | null>(null)
	/** A check or install is running (its button waits). */
	busy = $state(false)
	/** Android's "Install unknown apps" page was opened: say what to do on coming back. */
	askedForPermission = $state(false)
	#listening = false

	/**
	 * @description Asks the native side what it knows, checking GitHub when `force` (or once a day).
	 * A failure is reported and leaves the last answer.
	 */
	async check(force: boolean): Promise<UpdateInfo | null> {
		// (Only written, never read here: the screens' effects call this, and reading `busy` would re-run them.)
		if (force) this.busy = true
		try {
			this.info = await call('checkUpdate', { force })
		} catch (error) {
			// REPORT: the check itself failed (not "offline", which comes back as an answer); say so.
			console.error('[oxidian-companion] checkUpdate failed', error)
			if (force) notices.show('Couldn’t check for updates.', { tone: 'error' })
		} finally {
			if (force) this.busy = false
		}
		return this.info
	}

	/**
	 * @description Downloads the update and opens Android's installer; or opens Android's permission page
	 * first, when this app may not install yet.
	 */
	async install(): Promise<void> {
		if (this.busy) return
		this.busy = true
		await this.#listen()
		try {
			const { state } = await call('installUpdate', {})
			this.askedForPermission = state === 'permission'
		} catch (error) {
			// REPORT: the download failed or was refused; the message says why, in words for people.
			console.error('[oxidian-companion] installUpdate failed', error)
			notices.show(installErrorText(error), { tone: 'error' })
		} finally {
			this.busy = false
			this.progress = null
		}
	}

	/** @description Opens the release's page on GitHub, saying so when it can't. */
	async openPage(url: string): Promise<void> {
		try {
			await call('openUrl', { url })
		} catch (error) {
			// REPORT: no browser answered; say so.
			console.error('[oxidian-companion] openUrl failed', error)
			notices.show('The release page couldn’t be opened.', { tone: 'error' })
		}
	}

	/** Follows the download's progress (once). */
	async #listen(): Promise<void> {
		if (this.#listening) return
		this.#listening = true
		await listen('updateProgress', (progress) => {
			if (this.busy) this.progress = progress
		})
	}
}

/** The updater, shared by Settings and the check when the app opens. */
export const updates = new Updates()

/** Where the version last told about is kept, so the notice shows once per version, not on every opening. */
const TOLD_KEY = 'oxidian-update-told'

/**
 * @description The check when the app opens (the native side's daily one): a newer version gets one notice,
 * with a button to Settings' Updates section.
 * @param open - shows the Updates section
 */
export async function announceUpdate(open: () => void): Promise<void> {
	const latest = (await updates.check(false))?.latest
	if (!latest || localStorage.getItem(TOLD_KEY) === latest.version) return
	localStorage.setItem(TOLD_KEY, latest.version)
	notices.show(`Version ${latest.version} of the app is available.`, { action: { label: 'Update', run: open } })
}
